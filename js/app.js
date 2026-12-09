import './prefijo.js';
// UI del cancionero. Solo usa `ds` (DataSource) para leer y guardar.
import { LocalDataSource, ClaveError } from './datasource.js';
import { ApiDataSource } from './apidatasource.js';
import { CONFIG } from './config.js';
import { demoSeed, demoNovedades } from './demo.js';
import { KEYS, keyAt, shiftTo, keyOption, showKey, transposer, tonosDelItem, tonoMas, intervalo, enTonos, tituloTransportado, CHORD, sugerirTono } from './music.js';
import { lineasATexto, textoALineas, chordy, juntarAcordes, cambiosAlGuardar } from './texto.js';
import { prepare, blocksOf, contenidoDe, SUBA, defArr, isDefArr, mismoOrden, variantesDe, blockText, norm, base, rOf, labOf, summary, historyOf, search, fmt, isoOf } from './songs.js';
import { CONSERVA, OCULTAS, TITULOS } from './grupos.js';
import { VISTA_CANCIONES, VISTA_REUNION } from './vista-tema.js';
import { partirCancion } from './pegar.js';
import { limpiarSitio } from './limpiar.js';

// Motor real si hay iglesia (?c= o config) y no se pidió ?demo=1; si no, modo demo local.
const qs = new URLSearchParams(location.search);
const IGLESIA = qs.get('c') || CONFIG.iglesia;
// La copia de prueba (…/cancionero-prueba/) es siempre demo: nunca habla con el motor ni con el Drive.
const DEMO = location.pathname.startsWith('/cancionero-prueba/') || qs.has('demo') || !IGLESIA || !CONFIG.motor[CONFIG.entorno];
const ds = DEMO ? new LocalDataSource({ seedFn: demoSeed, novFn: demoNovedades }) : new ApiDataSource({ url: CONFIG.motor[CONFIG.entorno], iglesia: IGLESIA });

// ---------- Estado ----------
const prefs = (() => { try { return JSON.parse(localStorage.getItem('cancionero:prefs') || '{}'); } catch (e) { return {}; } })();
const P = { not: prefs.not || 0, adj: prefs.adj || 0, sadj: prefs.sadj || 0, modos: prefs.modos || {}, tema: prefs.tema || '', estilo: prefs.estilo || '', nombre: prefs.nombre || '', verNotas: prefs.verNotas !== false };
// A− / A+ (v82): P.adj (Músico) y P.sadj (Cantante) son px de más o de menos sobre el tamaño que entra a lo ancho. Lo
// guardado de antes podía quedar muy lejos (el contador seguía de largo en los topes): al abrir se acota a lo que alguna
// hoja puede mostrar. Músico: final 9–40 px, partida 11–18; Cantante: final 10–44, partida 12–28 (ver TAM y topesTam).
const ADJ_RANGO = { adj: [-9, 29], sadj: [-18, 32] };
let ADJ_CORREGIDO = false;
for (const k in ADJ_RANGO) { const [lo, hi] = ADJ_RANGO[k], v = Math.max(lo, Math.min(hi, Math.round(+P[k] || 0))); if (v !== P[k]) { P[k] = v; ADJ_CORREGIDO = true; } }
/** Modo claro / oscuro de este dispositivo ('' = el del sistema) y tema ('' = Zafiro, el principal).
 *  Lo aplica también index.html antes de pintar (TEMAS está ahí: nombre, fuentes y color de la barra de cada uno). */
const TEMAS = window.TEMAS || {};
function aplicarTema() {
  const t = P.tema === 'light' || P.tema === 'dark' ? P.tema : '', e = TEMAS[P.estilo] ? P.estilo : '', R = document.documentElement;
  if (t) R.dataset.theme = t; else delete R.dataset.theme;
  if (e) { R.dataset.estilo = e; window.cargarFuentesTema?.(e); } else delete R.dataset.estilo;
  const metas = document.querySelectorAll('meta[name="theme-color"]');
  // Los colores salen de las etiquetas de index.html (una por esquema): sin tema forzado, cada una vuelve a su color.
  metas.forEach(m => { if (!m.dataset.orig) m.dataset.orig = m.content; });
  const de = esq => e ? TEMAS[e].barra[esq === 'dark' ? 1 : 0] : [...metas].find(m => m.media.includes(esq))?.dataset.orig;
  metas.forEach(m => { m.content = de(t || (m.media.includes('dark') ? 'dark' : 'light')); });
}
aplicarTema();
const savePrefs = () => { try { localStorage.setItem('cancionero:prefs', JSON.stringify(P)); } catch (e) {} };
if (ADJ_CORREGIDO) savePrefs();

let SONGS = [], REG = [], SES = [], PERS = [], INFO = {}, SWREG = null, ACTUALIZANDO = false;
const unlocked = {};             // id de reunión → clave verificada (solo en memoria)
let view = { shift: 0 };          // estado de la hoja abierta
let lastQ = '';

const app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = s => app.querySelector(s), $$ = s => [...app.querySelectorAll(s)];
// Canciones fijas de la vista previa de temas (id "vista-…", nunca están en la lista).
const VISTA_SONGS = prepare(VISTA_CANCIONES.map(x => ({ ...x })));
const songBy = id => SONGS.find(s => s.id === id) || (String(id).startsWith('vista-') ? VISTA_SONGS.find(s => s.id === id) : undefined);
const sesBy = id => SES.find(r => r.id === id);
// Canciones y versiones (SPEC §0, regla cerrada el 28-11-2026): mismo título = misma canción; sus Word son la misma
// canción en otro tono (no se comparan acordes ni partes). Hay versiones distintas solo si cambia el intérprete o si el
// título trae una variante con nombre ("(New)", "(Simple)", "(Con subida)", "(Himno)"). Sin intérprete cargado, cuenta
// como la misma que las otras de su título.
// GR = id → Word de su versión; REP = id → { id que se muestra, regla del tono }; VERS = id → versiones de su título.
const VARIANTE = /\s*\((new|simple|con subida|himno)\)\s*$/i;
const claveT = t => norm(t).replace(/\s+/g, '');
const varianteDe = s => (VARIANTE.exec(s.titulo) || [])[1] || '';
let GR = {}, REP = {}, VERS = {};
function repDe(ids) {
  // Regla 1: el tono original del intérprete (si hay un Word en ese tono). Regla 2: el tono más usado en el
  // Registro (empate: el más reciente). Regla 3: el del primer Word (o el que Lautaro dijo que se conserva).
  const orig = ids.map(id => String(songBy(id).tonoOriginal || '').split(/\s*[-→]\s*/)[0]).find(Boolean);
  const r1 = ids.find(id => CONSERVA.includes(id)) || orig && ids.find(id => songBy(id).tono === orig);
  if (r1) return { id: r1, regla: 1 };
  const n = {}, ult = {}, porId = {};
  historyOf(ids, REG, SES, songBy).forEach(x => { const t = String(x.t || '').split(/\s*[-→]\s*/)[0]; if (!t) return;
    n[t] = (n[t] || 0) + 1; porId[x.id] = (porId[x.id] || 0) + 1; if ((x.f || '') >= (ult[t] || '')) ult[t] = x.f || ''; });
  const T = Object.keys(n).sort((a, b) => n[b] - n[a] || (ult[b] || '').localeCompare(ult[a] || ''))[0];
  return { id: !T ? ids[0] : ids.find(id => songBy(id).tono === T) || [...ids].sort((a, b) => (porId[b] || 0) - (porId[a] || 0))[0], regla: T ? 2 : 3 };
}
function armarGrupos() {
  GR = {}; REP = {}; VERS = {};
  const porTitulo = {};
  SONGS.forEach(s => { if (s.medley || s.oculta) return; (porTitulo[claveT(s.titulo.replace(VARIANTE, ''))] ||= []).push(s); });
  Object.values(porTitulo).forEach(L => {
    const ver = new Map();
    L.forEach(s => { const v = varianteDe(s), k = v ? 'v:' + claveT(v) : interp(s) ? 'i:' + claveT(interp(s)) : '';
      if (!ver.has(k)) ver.set(k, []); ver.get(k).push(s.id); });
    const sinI = ver.get('') || []; ver.delete('');
    const V = [...ver.values()];
    // Sin intérprete ni variante: se suma a una versión sin paréntesis; si todas tienen paréntesis, es una versión aparte
    // (v134: "Con mis manos levantadas [G-F]" quedaba escondida dentro de "(Simple)").
    if (!V.length) V.push(sinI); else if (sinI.length) { const g = V.find(ids => !varianteDe(songBy(ids[0]))); if (g) g.push(...sinI); else V.push(sinI); }
    V.forEach(ids => { if (ids.length < 2) return; const r = repDe(ids); ids.forEach(id => { GR[id] = ids; REP[id] = r; }); });
    if (V.length < 2) return;
    // La sugerida primero: la versión más tocada (Registro y reuniones); empate, la de sin variante y el orden de la carpeta.
    const usos = ids => historyOf(ids, REG, SES, songBy).length;
    const lista = V.map(ids => { const id = REP[ids[0]] ? REP[ids[0]].id : ids[0], x = songBy(id);
      return { id, ids, nombre: nombreVersion(x), n: usos(ids) }; })
      .sort((a, b) => b.n - a.n || !!varianteDe(songBy(a.id)) - !!varianteDe(songBy(b.id)));
    L.forEach(s => { VERS[s.id] = lista; });
  });
  // v140 (Lautaro, "Con mis manos levantadas (Simple)" [E] y [G]): los Word del mismo grupo son la misma canción en
  // otro tono; el dato que le falta a uno se toma de otro del grupo (intérprete, tono original, BPM, links).
  const yaVisto = new Set();
  Object.values(GR).forEach(ids => { if (yaVisto.has(ids)) return; yaVisto.add(ids);
    ['interprete', 'tonoOriginal', 'bpm', 'link', 'spotify'].forEach(c => {
      const de = ids.map(songBy).find(x => x && x[c] && x[c] !== '-'); if (!de) return;
      ids.forEach(id => { const x = songBy(id); if (x && !x[c]) { x[c] = de[c]; if ((c === 'link' || c === 'spotify') && de.linkDe && de.linkDe[c]) x.linkDe = { ...(x.linkDe || {}), [c]: de.linkDe[c] }; } });
    }); });
}
// Etiqueta del tono en el encabezado (mismas reglas que la agrupación): "Tono original X" (del intérprete),
// si no "Tono habitual X" (el que más se repite en el Registro; empate: el más reciente), si no "Tono registrado X" (el del Word).
// "▶ Escuchar" (v92; Spotify v93): links de la columna Link de la planilla (el motor manda solo los válidos y los vuelve
// a validar acá). Con uno solo, el botón lo abre directo; con YouTube y Spotify, abre una hoja para elegir. Siempre afuera
// (app de YouTube / Spotify en el celular, pestaña nueva en la compu).
const LINK_YT = /^https?:\/\/(www\.|m\.|music\.)?(youtube\.com\/(watch\?v=|shorts\/|live\/)|youtu\.be\/)[\w-]{11}([?&#][\w=&%.-]*)?$/;
const LINK_SP = /^https:\/\/open\.spotify\.com\/(intl-[a-z-]+\/)?(track|album|playlist)\/[A-Za-z0-9]{22}([?#][\w=&%.:-]*)?$/;
const linksDe = s => ({ yt: s && LINK_YT.test(String(s.link || '').trim()) ? String(s.link).trim() : '',
  sp: s && LINK_SP.test(String(s.spotify || '').trim()) ? String(s.spotify).trim() : '' });
// v128 (pedido por Lautaro): los links se cargan y se cambian desde este mismo botón, al lado del BPM (o de lo último
// del renglón), no en "Datos de la canción". Sin links dice "+ Link"; con alguno, "▶ Escuchar". Siempre abre la hoja.
const escuchar = s => { if (!s || s.medley) return ''; const L = linksDe(s), hay = L.yt || L.sp;
  return ` <button type="button" class="escuchar${hay ? '' : ' vacio'}" data-escuchar="${esc(s.id)}" aria-haspopup="dialog">${hay ? '▶ Escuchar' : '+ Link'}</button>`; };
// Logos de YouTube y Spotify (sus colores en --yt / --sp de css/app.css).
const LOGO = {
  yt: '<svg viewBox="0 0 28 20" aria-hidden="true"><rect width="28" height="20" rx="5" fill="var(--yt)"/><path d="M11 5.5v9l8-4.5z" fill="#fff"/></svg>',
  sp: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="var(--sp)"/><path d="M6.2 9.2c3.9-1.1 8.2-.8 11.6 1.1M6.8 12.4c3.2-.9 6.6-.6 9.4 1M7.4 15.4c2.5-.7 5.1-.5 7.3.8" fill="none" stroke="#000" stroke-width="1.7" stroke-linecap="round"/></svg>',
};
// Hoja "¿Dónde la escuchás?" (YouTube / Spotify). Cada opción es un link: lo abre el navegador y la hoja se cierra.
document.addEventListener('click', e => {
  const b = e.target.closest('[data-escuchar]'); if (!b) return;
  const s = songBy(b.dataset.escuchar); if (!s) return; const L = linksDe(s);
  // Cada servicio: con link, se abre (y al lado "Cambiar" o "Pedir cambio"); sin link, "Cargar link de …".
  const fila = (c, u, nom, logo) => u
    ? `<div class="destr"><a class="dest" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${logo}<b>${nom}</b></a><button type="button" class="destx" data-dx="${c}">${puedeLink(s, c) ? 'Cambiar' : 'Pedir cambio'}</button></div>`
    : `<button type="button" class="dest add" data-dx="${c}">${logo}<b>Cargar link de ${nom}</b></button>`;
  const w = document.createElement('div'); w.className = 'tsheetw';
  w.innerHTML = `<div class="veil"></div><div class="tsheet" role="dialog" aria-modal="true" aria-labelledby="esc-t"><div class="bar"></div>
    <h3 id="esc-t">${L.yt || L.sp ? '¿Dónde la escuchás?' : 'Link para escuchar'}</h3><p>${esc(s.titulo)}</p>
    <div class="vars">${fila('link', L.yt, 'YouTube', LOGO.yt)}${fila('spotify', L.sp, 'Spotify', LOGO.sp)}</div>
    <button type="button" class="ok">Cancelar</button></div>`;
  app.append(w);
  const cerrar = () => { cerrarHoja(w); document.removeEventListener('keydown', tecla); b.focus({ preventScroll: true, focusVisible: false }); };
  const tecla = ev => { if (ev.key === 'Escape') cerrar(); };
  document.addEventListener('keydown', tecla);
  w.querySelector('.veil').onclick = cerrar; w.querySelector('.ok').onclick = cerrar;
  w.querySelectorAll('.vars a').forEach(a => a.addEventListener('click', () => setTimeout(cerrar, 50)));
  w.querySelectorAll('[data-dx]').forEach(x => x.onclick = () => { const c = x.dataset.dx; cerrar();
    if (!sesionG()) { toast('Para cargar o cambiar un link, iniciá sesión con Google en Ajustes.'); return; }
    setTimeout(() => puedeLink(s, c) ? editarDato(s, c) : pedirCambioLink(s, c), 250); });
  w.querySelector('.vars a, .vars button').focus({ preventScroll: true });
  abrirHoja(w);
});
function tonoMeta(s) {
  if (s.metaVista) return esc(s.metaVista);     // canción fija de la vista previa: lo mismo que se ve en la lista
  if (s.tonoOriginal) return 'Tono original ' + esc(s.tonoOriginal);
  const T = tonoHabitual(s);
  return T ? 'Tono habitual ' + esc(T) : 'Tono registrado ' + esc(s.tono);
}
// Búsqueda sobre todos los Word; cada grupo aparece una sola vez, con su Word representativo.
// Un título con varias versiones (SPEC §0, 29-11-2026): una fila por versión, una abajo de la otra, en orden alfabético
// de intérprete; debajo del título, el intérprete y la variante con nombre. Tocar la fila abre esa versión directo.
// Nombre de una versión: intérprete y variante juntos si tiene los dos ("Majo Solis · Con subida").
function nombreVersion(x) {
  const v = varianteDe(x), i = interp(x), V = v && v[0].toUpperCase() + v.slice(1);
  return i && V ? i + ' · ' + V : V || i || x.titulo;
}
const repLista = id => VERS[id] ? VERS[id][0].id : REP[id] ? REP[id].id : id;
const porInterprete = V => [...V].sort((a, b) => (interp(songBy(a.id)) || a.nombre).localeCompare(interp(songBy(b.id)) || b.nombre, 'es', { sensitivity: 'base' })
  || a.nombre.localeCompare(b.nombre, 'es'));
const buscar = q => { const vistos = new Set();
  return [].concat(...search(SONGS.filter(s => !s.oculta), q, perOf).map(x => (VERS[x.s.id] || []).length > 1
    ? porInterprete(VERS[x.s.id]).map(v => ({ ...x, s: songBy(v.id), ver: v.nombre }))
    : [repLista(x.s.id) !== x.s.id ? { ...x, s: songBy(repLista(x.s.id)) } : x]))
    .filter(x => !vistos.has(x.s.id) && vistos.add(x.s.id)); };
// Versiones del mismo título o del mismo grupo (otro tono, otro archivo) comparten historial.
const versiones = id => { const s = songBy(id); if (!s) return [id]; const t = s.titulo.toLowerCase();
  return [...new Set([...SONGS.filter(x => x.titulo.toLowerCase() === t).map(x => x.id), ...(GR[id] || [])])]; };
const perOf = id => summary(versiones(id), REG, SES, songBy).per;
// ===== INTERRUPTOR DE ANIMACIONES =====
// false = ninguna animación en toda la app (cambios de pantalla, Cantante/Músico, transportar, hojas que suben,
// botones que se achican). Con "reducir movimiento" en el teléfono pasa lo mismo aunque esté en true.
const ANIMACIONES = true;
if (!ANIMACIONES) document.documentElement.classList.add('sin-animaciones');
const reduced = () => !ANIMACIONES || matchMedia('(prefers-reduced-motion: reduce)').matches;
// Tono con que se muestra y abre una canción (misma regla que el encabezado): original del intérprete;
// si no, el habitual (el que más se repite en el Registro; empate: el más reciente); si no, el del Word.
const tonoHabitual = s => { const n = {}, ult = {};
  historyOf(versiones(s.id), REG, SES, songBy).forEach(x => { const t = String(x.t || '').split(/\s*[-→]\s*/)[0]; if (!t) return;
    n[t] = (n[t] || 0) + 1; if ((x.f || '') >= (ult[t] || '')) ult[t] = x.f || ''; });
  return Object.keys(n).sort((a, b) => n[b] - n[a] || (ult[b] || '').localeCompare(ult[a] || ''))[0] || ''; };
const tonoRegla = s => !s || s.medley ? (s && s.tono) || '' : String(s.tonoOriginal || '').split(/\s*[-→]\s*/)[0].trim() || tonoHabitual(s) || s.tono;
// v137 (Lautaro: "debería leer todos los menores como escalas"): un tono menor para una canción escrita en mayor se toma
// como su relativa mayor (Am → C, Em → G), no como la mayor de la misma letra (Am → A).
const relMayor = t => { const m = /^([A-G][#b]?)m$/.exec(t); return m ? KEYS[(KEYS.findIndex(k => shiftTo({ tono: k }, m[1]) === 0) + 3) % 12] : t; };
// v138 (Lautaro: "sería ideal que me tome el menor"): esa canción se muestra en menor: la lista, el sello y el tono
// actual dicen "Am", no "C" (los acordes son los mismos).
const menorRel = s => !!s && !s.medley && !/^[A-G][#b]?m/.test(s.tono || '') && /m$/.test(String(s.tonoOriginal || '').split(/\s*[-→]\s*/)[0].trim() || tonoHabitual(s));
const enMenor = k => { const m = /^([A-G][#b]?)(.*)$/.exec(k || ''); if (!m || /^m/.test(m[2])) return k; const i = KEYS.findIndex(x => shiftTo({ tono: x }, m[1]) === 0);
  return i < 0 ? k : ['Am', 'Bbm', 'Bm', 'Cm', 'C#m', 'Dm', 'Ebm', 'Em', 'Fm', 'F#m', 'Gm', 'G#m'][i]; };
const shOrig = s => { let t = tonoRegla(s); if (t && /m$/.test(t) && !/^[A-G][#b]?m/.test(s.tono || '')) t = relMayor(t); return t && t !== s.tono ? shiftTo(s, t) : 0; };
// Tono que se ve en la lista, el buscador y al agregar a una reunión: el mismo con que abre.
const tonoInicial = s => shOrig(s) ? keyOption({ ...s, tono: keyAt(s, shOrig(s)) }) : keyOption(s);
// Solo para mostrar (05-12-2026): si el tono es el original de la planilla escrito de otra forma (Db / C#), va como la planilla.
const ENARM = { 'C#': 'Db', 'D#': 'Eb', 'Gb': 'F#', 'G#': 'Ab', 'A#': 'Bb' };
const raizIgual = t => String(t || '').replace(/^([A-G][#b]?)/, r => ENARM[r] || r);
const escrito = (s, t) => { const o = String(s && s.tonoOriginal || '').split(/\s*[-→]\s*/)[0].trim(); return o && t && o !== t && raizIgual(o) === raizIgual(t) ? o : t; };
// Título de parte entre corchetes como en los Word; las repeticiones van afuera: "[Puente 2a] x2".
const corch = l => { const m = /^(.*?)(\s+[x×]\d+)$/.exec(l); return m ? `[${esc(m[1])}]${esc(m[2])}` : `[${esc(l)}]`; };
const interp = s => s.interprete && s.interprete !== '-' ? s.interprete : '';
const rid = s => s.verDe || s.id;   // id del Word (una versión de la planilla "<id>~n" abre el Word <id>)
// Ítems de reunión: canción ({ id }) o medley ({ tipo: 'medley', nombre, canciones: [{ id }] }).
// Canciones que ya no están en el cancionero (borradas o rechazadas, fase 9; pedido por Lautaro, 01-12-2026): se
// quitan de la reunión y arriba aparece un aviso que se cierra con ✕ ("La canción X ya no se encuentra…").
// El nombre sale de los que este teléfono ya vio (NOMBRES_VISTOS); cerrado, no vuelve a aparecer para esa reunión.
let NOMBRES_VISTOS = (() => { try { return JSON.parse(localStorage.getItem('cancionero.vistos')) || {}; } catch (e) { return {}; } })();
let AVISOS_X = (() => { try { return JSON.parse(localStorage.getItem('cancionero.faltanX')) || []; } catch (e) { return []; } })();
function avisoFaltan(r) {
  if (!SONGS.length) return '';
  const ids = [].concat(...(r.canciones || []).map(c => c.tipo === 'medley' ? (c.canciones || []).map(x => x.id) : [c.id]));
  const faltan = [...new Set(ids)].filter(id => id && !songBy(id) && !AVISOS_X.includes(r.id + ':' + id));
  return faltan.map(id => `<div class="faltan" role="status"><p>${NOMBRES_VISTOS[id] ? `La canción “${esc(NOMBRES_VISTOS[id])}”` : 'Una canción'} ya no se encuentra en el cancionero: se quitó de esta reunión.</p><button type="button" class="faltanx" data-fx="${esc(r.id + ':' + id)}" aria-label="Cerrar aviso">✕</button></div>`).join('');
}
document.addEventListener('click', e => { const b = e.target.closest('[data-fx]'); if (!b) return;
  AVISOS_X = AVISOS_X.concat(b.dataset.fx).slice(-300); try { localStorage.setItem('cancionero.faltanX', JSON.stringify(AVISOS_X)); } catch (x) {}
  b.closest('.faltan').remove(); });
// Notas de la reunión (prueba-guia): renglones { nota } intercalados entre las canciones; no son canciones.
const esNota = c => !!c && c.nota != null;
// En la lista de la reunión, cada nota es un renglón fino con su título (la primera línea); al tocarlo se despliega el resto.
const tituloNota = t => String(t).split('\n')[0];
const notaPlegada = t => { const [tit, ...resto] = String(t).split('\n'), cuerpo = resto.join('\n').trim();
  // Sin texto abajo no hay nada que desplegar: renglón simple, completo (si es largo, ocupa más de una línea).
  if (!cuerpo) return `<li class="rnota"><div class="rns">📝 ${esc(tit)}</div></li>`;
  return `<li class="rnota"><details><summary><span class="rnt">📝 ${esc(tit)}</span></summary><div class="rnb">${esc(cuerpo)}</div></details></li>`; };
const sinNotas = L => (L || []).filter(c => !esNota(c));
// Canción anterior o siguiente de la reunión (d = -1 | 1), salteando notas y canciones que ya no están.
const vecino = (r, i, d) => { for (let k = i + d; k >= 0 && k < r.canciones.length; k += d) if (itemOk(r.canciones[k])) return k; return -1; };
const itemOk = c => esNota(c) ? false : c.tipo === 'medley' ? (c.canciones || []).some(x => songBy(x.id)) : !!songBy(c.id);
const tituloItem = c => c.tipo === 'medley' ? (c.nombre || (c.canciones || []).map(x => (songBy(x.id) || {}).titulo).filter(Boolean).join(' + '))
  : ((songBy(c.id) || {}).titulo || '');
/** Ítem con el transporte personal del músico (d semitonos): tono de inicio y tonos por parte. */
// Cambiar el tono de inicio corre también los tonos elegidos por parte, así se conservan las subidas.
const cambiarInicio = (c, t) => { const d = intervalo(c.tono, t); c.tono = t; (c.arr || []).forEach(p => { if (p.tono) p.tono = tonoMas(p.tono, d); }); };
// Tono sugerido por persona (SPEC §0, 01-12-2026): la última vez que esa persona dirigió la canción (sin contar la
// reunión que se está armando). → { t, f, q } o null. Solo sugiere: el tono elegido no cambia si después cambia quién dirige.
const tonoPersona = (r, id, quien) => { const s = songBy(id); if (!s || !quien) return null;
  const x = summary(versiones(id), REG, SES.filter(z => z !== r && z.id !== r.id && !z.borrada), songBy).per[quien];
  const t0 = x && String(x.t || '').split(/\s*[-→]\s*/)[0].trim(); if (!t0) return null;
  return { t: keyOption({ ...s, tono: t0 }), f: x.f || '', q: quien }; };
const txtPersona = g => g ? `Última vez en ${esc(g.t)}${g.f ? ' <span class="nw">(' + fmt(g.f) + ')</span>' : ''}` : '';
const conDelta = (c, d) => !d ? c : { ...c, tono: tonoMas(c.tono, d), arr: (c.arr || []).map(p => p.tono ? { ...p, tono: tonoMas(p.tono, d) } : p) };

// ---------- Fechas (siempre en español; la fecha de una reunión es solo día: AAAA-MM-DD) ----------
const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const diaDe = f => { const [y, m, d] = String(f || '').split('-').map(Number); return y ? DIAS[new Date(y, m - 1, d).getDay()] : ''; };
/** "2026-11-29" → "Domingo 29-11-2026". */
const fechaLarga = f => f ? diaDe(f) + ' ' + fmt(f) : '';
/** Nombre de reunión para mostrar: si viene roto (fecha en inglés con hora y huso), se arma desde la fecha. */
const nombreSes = r => !r.nombre || /GMT|\d{1,2}:\d{2}:\d{2}|^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) /.test(r.nombre) ? fechaLarga(r.fecha) : r.nombre;

// Alto real visible: en Android (app instalada, pantalla completa) 100dvh incluye la barra de navegación
// del sistema y el pie quedaba debajo, obligando a hacer scroll.
const fijarAlto = () => document.documentElement.style.setProperty('--alto', innerHeight + 'px');
fijarAlto(); addEventListener('resize', fijarAlto);

// ---------- Navegación ----------
// Niveles (SPEC §0, 29-11-2026): 0 = Inicio · 1 = Canciones, Reuniones, Ajustes · 2 = una canción, una reunión, el
// Historial · 3 = una canción dentro de una reunión, una reunión del Historial (y así hacia adentro: edición, partes).
// La flecha de arriba y el atrás del sistema suben siempre UN nivel, al padre de la pantalla. Excepción: a la próxima
// reunión abierta desde el Inicio se vuelve al Inicio. La entrada k del historial siempre es de nivel k: entrar más
// profundo apila UN paso, el mismo nivel reemplaza, volver es history.go(-n). "Adelante" se anula.
let NAVDIR = 'fwd';
const segs = h => decodeURIComponent((h || '').replace(/^#/, '') || '/').split('/').filter(Boolean);
const INICIO = '#/inicio';
// Id de la reunión que se abrió desde el Inicio (dura en una recarga, como la ruta).
let DESDE_INICIO = (() => { try { return sessionStorage.getItem('cancionero:desdeInicio') || ''; } catch (e) { return ''; } })();
// Canción abierta desde Revisiones pendientes (01-12-2026, pedido por Lautaro): su flecha vuelve a Revisiones.
let DESDE_REV = (() => { try { return sessionStorage.getItem('cancionero:desdeRev') || ''; } catch (e) { return ''; } })();
const desdeRev = id => { DESDE_REV = id || ''; try { sessionStorage.setItem('cancionero:desdeRev', DESDE_REV); } catch (e) {} };
const desdeInicio = id => { DESDE_INICIO = id || ''; try { sessionStorage.setItem('cancionero:desdeInicio', DESDE_INICIO); } catch (e) {} };
const esPasada = r => !!r && !(r.fecha >= isoOf(new Date()));   // sin fecha cuenta como pasada (va al Historial)
const padre = h => {
  const p = segs(h);
  if (!p.length || p[0] === 'inicio') return null;
  if (p.length === 1) return p[0] === 'historial' ? '#/reuniones' : INICIO;      // canciones, reuniones, ajustes
  if (p[0] === 'cancion') return DESDE_REV && DESDE_REV === p[1] ? '#/ajustes/revisiones' : '#/canciones';                                  // la canción y su vista: mismo nivel
  if (p[0] === 'canciones') return '#/canciones';                                // cargar canción
  if (p[0] === 'ajustes') return p.length === 2 ? '#/ajustes' : '#/ajustes/revisiones';   // revisiones y corregir
  if (p[0] === 'reuniones') return '#/reuniones';                                // nueva reunión
  if (p[0] === 'reunion' && p.length === 2) return DESDE_INICIO === p[1] ? INICIO : esPasada(sesBy(p[1])) ? '#/historial' : '#/reuniones';
  if (p[0] === 'reunion') return '#/' + p.slice(0, -1).join('/');
  return INICIO;
};
const nivel = h => { let n = 0; for (let x = padre(h); x; x = padre(x)) n++; return n; };
/** Nombre de la pantalla de arriba, para la flecha: "Inicio", "Reuniones", el nombre de la reunión… */
const nombreDe = h => {
  const p = segs(h);
  if (!p.length || p[0] === 'inicio') return 'Inicio';
  if (p[0] === 'canciones') return 'Canciones';
  if (p[0] === 'reuniones') return 'Reuniones';
  if (p[0] === 'historial') return 'Historial';
  if (p[0] === 'ajustes') return p.length === 1 ? 'Ajustes' : 'Revisiones';
  if (p[0] === 'reunion') { const r = sesBy(p[1]); return p[2] === 'editar' ? 'Editar reunión' : r ? nombreSes(r) : 'Reunión'; }
  return 'Volver';
};
let NIVEL = 0, IGNORAR = 0, DESTINO = null, SALIR = 0, ULTIMO0 = INICIO;
const st = d => ({ nav: 1, d });
const irA = (hash, dir) => {
  const t = nivel(hash);
  if (t > NIVEL) { NAVDIR = dir || 'fwd'; history.pushState(st(t), '', hash); NIVEL = t; return render(); }
  if (t === NIVEL) { NAVDIR = dir || 'fwd'; history.replaceState(st(t), '', hash); return render(); }
  NAVDIR = 'back'; DESTINO = hash; history.go(t - NIVEL);     // vuelve; popstate dibuja
};
// Con una ventana abierta (ver "Ventanas encima"), navegar saca antes su entrada del historial: así no quedan atrás muertos.
const go = (hash, dir) => GUARD ? sacarGuarda(() => irA(hash, dir)) : irA(hash, dir);
const replaceHash = hash => {
  if (GUARD) { history.replaceState({ ...st(NIVEL), capa: 1 }, '', hash); GUARD_HASH = hash; }
  else history.replaceState(st(NIVEL), '', hash);
  guardarRuta(); PREV = location.hash; };
const atras = () => GUARD ? sacarGuarda(atras0) : atras0();
const atras0 = () => { if (NIVEL > 0) { NAVDIR = 'back'; history.back(); } else go(location.hash || INICIO, 'back'); };
// Al abrir la app (también la PWA instalada que el sistema "restaura" con la última URL) se arranca siempre en
// la pantalla principal. Solo una recarga dentro de la app (recargar o deslizar para actualizar) se queda donde
// estaba: la última pantalla va en sessionStorage, que dura en una recarga pero no cuando se cierra la app.
const RUTA_KEY = 'cancionero:ruta';
const guardarRuta = () => { try { sessionStorage.setItem(RUTA_KEY, location.hash || INICIO); } catch (e) {} };
function esRecarga() {
  let tipo = ''; try { tipo = (performance.getEntriesByType('navigation')[0] || {}).type || ''; } catch (e) {}
  let ruta = null; try { ruta = sessionStorage.getItem(RUTA_KEY); } catch (e) {}
  return tipo === 'reload' && ruta != null;
}
// "Compartir → Cancionero" (share_target del manifest, GET): ?st=título&sx=texto&su=link. Se guarda en el borrador de
// Cargar canción y se abre esa pantalla; la dirección queda sin esos datos. El link nunca se abre ni se busca.
function compartido() {
  const q = new URLSearchParams(location.search), st = q.get('st') || '', sx = (q.get('sx') || '').trim(), su0 = (q.get('su') || '').trim();
  if (!q.has('st') && !q.has('sx') && !q.has('su')) return false;
  ['st', 'sx', 'su'].forEach(k => q.delete(k));
  // Cifra Club comparte "Título - Artista <link>": con un link y como mucho 2 renglones más, es solo el link.
  const link = (/https?:\/\/\S+/.exec(sx) || [''])[0], soloLink = !!link && sx.replace(link, '').split('\n').filter(l => l.trim()).length <= 2;
  const su = su0 || (soloLink ? link : '') || (/^https?:\/\/\S+$/.test(st.trim()) ? st.trim() : '');
  const texto = soloLink ? '' : sx;
  history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + '#/canciones/cargar');
  if (!texto && !su) return false;
  const B = leerCarga(); B.compartido = { texto, url: su }; guardarCarga();
  return true;
}
function navInit() {
  const comp = compartido();
  if (!esRecarga()) { desdeInicio(''); desdeRev(''); history.replaceState(null, '', location.pathname + location.search + (comp ? '#/canciones/cargar' : INICIO)); }
  const h = location.hash || INICIO;
  if (history.state && history.state.nav) { NIVEL = history.state.d;   // recarga: el historial ya está armado
    if (history.state.capa) { IGNORAR++; history.back(); }               // se recargó con una ventana abierta: ya no está
    return; }
  const cadena = []; for (let x = h; x; x = padre(x)) cadena.unshift(x);
  // Debajo del nivel 0 queda una entrada "salida": atrás en la pantalla principal pide confirmar.
  history.replaceState(st(-1), '', cadena[0]);
  history.pushState(st(0), '', cadena[0]);
  for (let k = 1; k < cadena.length; k++) history.pushState(st(k), '', cadena[k]);
  NIVEL = cadena.length - 1;
}
addEventListener('popstate', e => {
  if (IGNORAR) { IGNORAR--; if (!IGNORAR) finGuarda(); return; }
  // Atrás con una ventana abierta: la cierra como Cancelar (sin guardar) y la pantalla queda donde estaba.
  if (GUARD) { GUARD = false; finGuarda(); const c = capas(); VISTOS = new Set(); if (c.length) c[c.length - 1].cerrar(); return; }
  if (e.state && e.state.capa) { IGNORAR++; history.back(); return; }   // "adelante" hacia una ventana ya cerrada
  const s = e.state;
  if (!s || !s.nav) {                                           // URL tipeada a mano o entrada vieja: se adopta como está
    NIVEL = nivel(location.hash); history.replaceState(st(NIVEL), '', location.hash || INICIO); return render();
  }
  if (s.d === -1) {                                             // atrás en la pantalla principal
    if (Date.now() - SALIR < 2500) { history.back(); return; }  // segundo toque: sale de la app
    SALIR = Date.now(); history.pushState(st(0), '', ULTIMO0); NIVEL = 0;
    toast('Tocá atrás de nuevo para salir'); return;
  }
  if (s.d > NIVEL) { IGNORAR = 1; history.go(NIVEL - s.d); return; }   // "adelante": nunca vuelve a donde estaba
  NIVEL = s.d; NAVDIR = 'back';
  if (DESTINO && location.hash !== DESTINO) history.replaceState(st(NIVEL), '', DESTINO);
  DESTINO = null; render();
});
// ---------- Ventanas encima de la pantalla y el atrás (v84, SPEC §0) ----------
// Todo lo que se abre encima (vista previa de temas, hojas, confirmaciones, clave, menús chicos, buscador de canciones,
// creador de medley, nombre nuevo, modo edición de acordes) suma UNA entrada al historial (la "guarda", misma URL).
// El atrás del celular o de la compu saca la guarda y cierra lo de más arriba como Cancelar, sin guardar nada. Si se
// cierra con sus botones (Cancelar, Aplicar, Guardar…), la guarda se saca sola: el atrás siguiente sube de nivel.
// Se detecta mirando la página (MutationObserver), así cada ventana no tiene que avisar.
let GUARD = false, GUARD_HASH = null, TRAS_GUARD = null, VISTOS = new Set();
const tecleaEscape = el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
const abierta = el => !!el && el.isConnected && !el.closest('.cierra, [hidden]');
/** Lo que está abierto encima, de abajo hacia arriba: { k (para reconocerla), cerrar (como Cancelar) }. */
function capas() {
  const c = [], pone = (k, cerrar) => c.push({ k, cerrar });
  if (view.editAc && $('#edok')) pone('ed:' + view.editAc, () => ($('#edx') || $('#edok'))?.click());   // editar la canción: el atrás es Cancelar
  const mbx = $('#mbx'); if (abierta(mbx)) pone(mbx, () => $('#mbc')?.click());
  const sg = $('#sg'); if (abierta(sg) && sg.firstElementChild) pone(sg, () => { sg.innerHTML = ''; $('#ad')?.blur(); });   // la lista del medley va con su recuadro
  $$('.newp').forEach(b => pone(b, () => b.lastElementChild.click()));
  document.querySelectorAll('.tsheetw:not(.cierra)').forEach(w => pone(w, () => tecleaEscape(document)));
  document.querySelectorAll('.askf').forEach(f => { if (abierta(f)) pone(f, () => { const n = f.querySelector('#n, #cx'); if (n) n.click(); else cerrarAviso(f.parentElement); }); });
  document.querySelectorAll('.pop').forEach(p => pone(p, () => tecleaEscape(document)));
  const v = document.querySelector('.vista:not(.cierra)'); if (v) pone(v, () => tecleaEscape(v));
  return c;
}
function sacarGuarda(luego) { if (!GUARD) return luego?.(); GUARD = false; TRAS_GUARD = luego || null; IGNORAR++; history.back(); }
function finGuarda() {   // ya se volvió a la entrada de la pantalla
  if (GUARD_HASH && location.hash !== GUARD_HASH) history.replaceState(st(NIVEL), '', GUARD_HASH);
  GUARD_HASH = null; const f = TRAS_GUARD; TRAS_GUARD = null; f?.();
}
function revisarCapas() {
  const c = capas(), nueva = c.some(x => !VISTOS.has(x.k));
  VISTOS = new Set(c.map(x => x.k));
  if (nueva && !GUARD && !TRAS_GUARD) { GUARD = true; history.pushState({ ...st(NIVEL), capa: 1 }, '', location.hash); }
  else if (!c.length && GUARD) sacarGuarda();
}
let REVISA = false;
new MutationObserver(() => { if (REVISA) return; REVISA = true; queueMicrotask(() => { REVISA = false; revisarCapas(); }); })
  .observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
// Links internos (#/…): pasan por go para respetar los niveles.
document.addEventListener('click', e => {
  const a = e.target.closest('a[href^="#/"]'); if (!a || e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault(); a.hasAttribute('data-back') ? atras() : go(a.getAttribute('href'));
});

// ---------- Movimiento entre pantallas (SPEC §10; v78 29-11-2026, v79 30-11-2026) ----------
// Abrir un elemento (canción de la lista, canción de la reunión): la pantalla nueva crece desde lo
// que se tocó; al volver, se achica hacia el mismo lugar. Entrar a una reunión y Siguiente / Anterior: de costado.
// Usa las View Transitions del navegador (Chrome / Android y Safari 18+; sin ellas, el cambio es instantáneo): el
// navegador saca una foto de la pantalla vieja y de la nueva, y acá se mueven esas fotos solo con transform y opacity,
// que las mueve la placa de video aunque el teléfono esté ocupado armando la pantalla. Nada de recortes, tamaños ni
// sombras animadas. Ir: 0,28 s; volver: 0,22 s (más rápido). Una sola curva, sin rebote.
const EASE = 'cubic-bezier(.32, .72, 0, 1)';
const T = { abrir: 280, volver: 220, izq: 260, der: 220, modo: 220, fundido: 160,
  hoja: 260, hojaFuera: 200, velo: 220, veloFuera: 180, aviso: 220, avisoFuera: 160, fila: 240, filaFuera: 180, sello: 220, selloFuera: 160, resalta: 500 };
let PREV = '';
const SCROLLS = {};   // dónde estaba cada lista al abrir algo: al volver, la lista queda igual y la pantalla se achica hacia la fila
const num = x => /^\d+$/.test(x || '');
function movimiento(de, a) {
  const D = segs(de), A = segs(a), q = x => CSS.escape(x);
  const ini = x => !x.length || x[0] === 'inicio';
  const lista = x => ini(x) || (x.length === 1 && (x[0] === 'reuniones' || x[0] === 'historial'));
  const reu = x => x[0] === 'reunion' && x.length === 2, cancionReu = x => x[0] === 'reunion' && x.length === 3 && num(x[2]);
  if (D[0] === 'canciones' && D.length === 1 && A[0] === 'cancion') return { t: 'abrir', sel: `[data-id="${q(A[1])}"]` };
  if (A[0] === 'canciones' && A.length === 1 && D[0] === 'cancion') return { t: 'volver', sel: `[data-id="${q(D[1])}"]` };
  if (reu(D) && cancionReu(A) && A[1] === D[1]) return { t: 'abrir', sel: `[data-o="${A[2]}"]` };
  if (reu(A) && cancionReu(D) && A[1] === D[1]) return { t: 'volver', sel: `[data-o="${D[2]}"]` };
  // Pestañas de abajo (v159): de costado, según el orden de la barra (Inicio · Canciones · Reuniones · Ajustes).
  const tab = x => x.length <= 1 ? ['inicio', 'canciones', 'reuniones', 'ajustes'].indexOf(x[0] || 'inicio') : -1, td = tab(D), ta = tab(A);
  if (td >= 0 && ta >= 0 && td !== ta) return { t: ta > td ? 'izq' : 'der' };
  // Historial: crece desde el botón flotante de Reuniones y al volver se achica hacia él.
  if (D.length === 1 && D[0] === 'reuniones' && A.length === 1 && A[0] === 'historial') return { t: 'abrir', sel: '#fab-hist' };
  if (A.length === 1 && A[0] === 'reuniones' && D.length === 1 && D[0] === 'historial') return { t: 'volver', sel: '#fab-hist' };
  if (lista(D) && reu(A)) return { t: 'izq' };
  if (reu(D) && lista(A)) return { t: 'der' };
  if (cancionReu(D) && cancionReu(A) && D[1] === A[1] && D[2] !== A[2]) return { t: +A[2] > +D[2] ? 'izq' : 'der' };
  return null;
}
// Rectángulo de un elemento si se ve (aunque sea una parte) en la pantalla.
const enPantalla = el => { if (!el) return null; const r = el.getBoundingClientRect(); return r.width && r.bottom > 0 && r.top < innerHeight ? r : null; };
// Transform que lleva la pantalla entera (origen arriba a la izquierda, ver CSS) a ocupar el rectángulo r.
const aCaja = r => `translate(${r.left}px, ${r.top}px) scale(${r.width / innerWidth}, ${r.height / innerHeight})`;
function animarVt(t, r) {
  const R = document.documentElement, A = [], img = n => `::view-transition-${n}(root)`;
  // fill "both": cada imagen queda en su estado final hasta que el navegador saca la transición. Sin eso, la pantalla
  // vieja volvía a verse entera uno a tres cuadros al final de "volver" (el flash de la v78).
  const anim = (n, kf, ms) => A.push(R.animate(kf, { duration: ms, easing: EASE, fill: 'both', pseudoElement: img(n) }));
  if (t === 'abrir') {
    // Crece desde lo que se tocó; se termina de ver a mitad de camino.
    anim('new', [{ transform: aCaja(r), opacity: 0 }, { opacity: 1, offset: .45 }, { transform: 'none', opacity: 1 }], T.abrir);
  } else if (t === 'volver') {
    // Se achica hacia el mismo lugar y se funde en la segunda mitad. Si ese lugar no se ve, se aleja apenas y se funde.
    const fin = r ? aCaja(r) : `translate(${innerWidth * .02}px, ${innerHeight * .02}px) scale(.96)`;
    anim('old', [{ transform: 'none', opacity: 1 }, { opacity: 1, offset: .35 }, { transform: fin, opacity: 0 }], T.volver);
  } else {
    // De costado, como las páginas del teléfono: la que va arriba se mueve entera y la de abajo solo un 30 %.
    const ida = t === 'izq', ms = T[t];
    anim('new', [{ transform: `translateX(${ida ? 100 : -30}%)` }, { transform: 'none' }], ms);
    anim('old', [{ transform: 'none' }, { transform: `translateX(${ida ? -30 : 100}%)` }], ms);
  }
  return A;
}
// Transición en curso. Si se toca algo mientras corre, se corta en seco y lo nuevo se dibuja sin animar: empezar una
// transición encima de otra animada así hace que Chromium cierre la página (visto el 29-11-2026), y además se siente
// más rápido.
let VT = null, VT_ANIMS = [];
function cortarVt() {
  VT_ANIMS.forEach(a => { try { a.cancel(); } catch (e) {} }); VT_ANIMS = [];
  try { VT.skipTransition(); } catch (e) {}
  VT = null; delete document.documentElement.dataset.vt;
}
function transition(fn) {
  const R = document.documentElement;
  R.dataset.dir = NAVDIR; NAVDIR = 'fwd';
  const de = PREV; PREV = location.hash;
  let m = de && de !== PREV ? movimiento(de, PREV) : null, rect = null;
  if (m && m.t === 'abrir') SCROLLS[de] = scrollY;
  const a = PREV, dibujar = m && m.t === 'volver' && SCROLLS[a] != null ? () => { fn(); scrollTo(0, SCROLLS[a]); } : fn;
  if (!document.startViewTransition || reduced() || document.hidden) { dibujar(); return; }
  if (VT) { cortarVt(); dibujar(); return; }
  if (m && m.t === 'abrir' && !(rect = enPantalla(document.querySelector(m.sel)))) m = null;
  if (m) R.dataset.vt = m.t;
  // Si el navegador no llega a ejecutar la transición (pestaña en segundo plano), dibujar igual.
  let done = false;
  const once = () => { if (done) return; done = true; dibujar(); if (m && m.t === 'volver') rect = enPantalla(document.querySelector(m.sel)); };
  const vt = VT = document.startViewTransition(once);
  vt.ready.then(() => { if (m && VT === vt) VT_ANIMS = animarVt(m.t, rect); }).catch(() => {});   // saltearla no es un error
  // Al terminar (las fotos ya no existen) se cancelan las animaciones: con fill "both" quedarían colgadas en el documento.
  vt.finished.catch(() => {}).finally(() => { if (VT === vt) { VT_ANIMS.forEach(x => x.cancel()); VT = null; VT_ANIMS = []; if (R.dataset.vt === (m && m.t)) delete R.dataset.vt; } });
  setTimeout(() => { if (!done) { vt.skipTransition?.(); once(); } }, 300);
}

// Fundido de opacidad solo en los elementos que se ven (no en los cientos de acordes de la hoja: cada elemento animado
// es una capa más para la placa de video). Devuelve las animaciones.
const fundirVisibles = (els, kf, o) => els.filter(enPantalla).map(el => el.animate(kf, { duration: T.fundido, easing: EASE, ...o }));
const ACORDES = '.lines .sg > b:not(:empty), .lines .ch, .lines .mix';

// Cantante ⇄ Músico en una canción: los acordes se funden y la letra se acomoda suave (FLIP: cada renglón de letra y
// cada título de parte sale de donde estaba, solo con transform). El renglón de arriba de todo queda en su lugar.
// Solo se animan los que se ven. A Cantante: primero se apagan los acordes (0,1 s, esperando a que terminen) y recién
// después se arma la hoja nueva, para que el trabajo de armarla no frene el fundido a la mitad.
function morphModo(dibujar, aMusico) {
  if (reduced()) { dibujar(); return; }
  const marcas = () => { const m = new Map(); $$('.lines [data-l], .lines .parte > .sec').forEach(el => m.set(el.dataset.l || 's' + el.parentElement.dataset.k, el)); return m; };
  // Tamaño de letra por tipo de renglón (todos los de una clase tienen el mismo): una sola lectura de estilo por tipo.
  const fsDe = (c => el => { const k = el.className + el.tagName; return c[k] ??= parseFloat(getComputedStyle(el).fontSize); });
  const paso = () => {
    const antes = new Map(), fs0 = fsDe({}); let ancla = null;
    marcas().forEach((el, k) => { const r = enPantalla(el); if (r) { antes.set(k, { b: r.bottom, l: r.left, fs: fs0(el) }); if (!ancla && r.top >= 0) ancla = k; } });
    dibujar();
    const despues = marcas(), fs1 = fsDe({});
    if (ancla && despues.get(ancla)) scrollBy(0, despues.get(ancla).getBoundingClientRect().bottom - antes.get(ancla).b);
    despues.forEach((el, k) => {
      const r = enPantalla(el); if (!r) return;
      const o = antes.get(k);
      if (!o) { el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: T.fundido, easing: EASE }); return; }
      const dx = o.l - r.left, dy = o.b - r.bottom, s = o.fs / fs1(el);
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(s - 1) < .01) return;
      el.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${s})` }, { transform: 'none' }], { duration: T.modo, easing: EASE });
    });
    // Los acordes aparecen con un fundido, apenas después de que la letra empieza a moverse.
    if (aMusico) fundirVisibles($$(ACORDES), [{ opacity: 0 }, { opacity: 1 }], { delay: 40, fill: 'backwards' });
  };
  if (aMusico) { paso(); return; }
  const out = fundirVisibles($$(ACORDES), [{ opacity: 1 }, { opacity: 0 }], { duration: 100, fill: 'forwards' });
  if (!out.length) { paso(); return; }
  Promise.all(out.map(a => a.finished)).then(paso, paso);
}
// Feedback de un cambio en el lugar: una clase que dispara un fundido corto en CSS. Siempre sobre un elemento recién
// dibujado (la lista se arma de nuevo), así que no hace falta reiniciar la animación.
const fundir = (el, c) => { if (el && !reduced()) el.classList.add(c); };

// ===== Hojas, confirmaciones, filas, resaltado y ✓ (v80) =====
// Hojas: suben desde abajo (0,26 s) y el fondo se oscurece (0,22 s); al cerrar bajan y se aclara, más rápido (0,2 / 0,18 s).
// Al cerrar, la hoja pasa a <body> (si la pantalla se redibuja, termina de bajar igual), se queda en su último cuadro y
// recién ahí se saca: así no vuelve a verse ni un cuadro (el mismo problema que el destello al volver de la v79).
const OJO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const OJO_NO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path d="M4 4l16 16"/></svg>';
/** Hoja con un solo texto (notas de la reunión, dinámicas): Guardar llama guardar(texto recortado; '' = quitar). */
function hojaTexto(titulo, valor, max, ayuda, guardar) {
  const w = document.createElement('div'), foco = document.activeElement; w.className = 'tsheetw';
  w.innerHTML = `<div class="veil"></div><div class="tsheet" role="dialog" aria-modal="true" aria-labelledby="ht-t"><div class="bar"></div>
    <h3 id="ht-t">${esc(titulo)}</h3><form class="form" id="htf"><textarea id="htx" rows="3" maxlength="${max}" aria-label="${esc(titulo)}">${esc(valor)}</textarea>
    <p class="hint">${esc(ayuda)}</p>
    <div class="edr"><button class="primary">Guardar</button><button type="button" id="htc">Cancelar</button>${valor ? '<button type="button" id="htb" class="del">Quitar</button>' : ''}</div></form></div>`;
  app.append(w); abrirHoja(w);
  const tecla = ev => { if (ev.key === 'Escape') cerrar(); };
  const cerrar = () => { cerrarHoja(w); document.removeEventListener('keydown', tecla); if (foco && foco.isConnected) foco.focus({ preventScroll: true }); };
  document.addEventListener('keydown', tecla);
  const fin = t => { document.removeEventListener('keydown', tecla); cerrarHoja(w); guardar(t); };
  w.querySelector('.veil').onclick = cerrar; w.querySelector('#htc').onclick = cerrar;
  const b = w.querySelector('#htb'); if (b) b.onclick = () => fin('');
  w.querySelector('#htf').onsubmit = ev => { ev.preventDefault(); fin(w.querySelector('#htx').value.trim().slice(0, max)); };
  w.querySelector('#htx').focus({ preventScroll: true });
}
function abrirHoja(w, sinAnim) {
  if (reduced() || sinAnim) return;
  w.querySelector('.tsheet').animate([{ transform: 'translateY(100%)' }, { transform: 'none' }], { duration: T.hoja, easing: EASE });
  w.querySelector('.veil').animate([{ opacity: 0 }, { opacity: 1 }], { duration: T.velo, easing: EASE });
}
function cerrarHoja(w) {
  if (!w || w.classList.contains('cierra')) return;
  if (reduced() || !w.isConnected) { w.remove(); return; }
  const s = w.querySelector('.tsheet'), v = w.querySelector('.veil');
  // Si se cierra mientras todavía sube, baja desde donde está.
  const ts = getComputedStyle(s).transform, ov = +getComputedStyle(v).opacity;
  [s, v].forEach(x => x.getAnimations().forEach(a => a.cancel()));
  w.classList.add('cierra'); document.body.append(w);
  const A = [s.animate([{ transform: ts === 'none' ? 'none' : ts }, { transform: 'translateY(100%)' }], { duration: T.hojaFuera, easing: EASE, fill: 'forwards' }),
    v.animate([{ opacity: ov }, { opacity: 0 }], { duration: T.veloFuera, easing: EASE, fill: 'forwards' })];
  Promise.all(A.map(a => a.finished)).catch(() => {}).then(() => { w.remove(); if (NUEVOS) redibujar(); });
}
// Confirmaciones y clave (en la página, debajo de los botones): suben un poco y aparecen; al cerrar bajan un poco y se
// van, más rápido. Igual que las hojas: se quedan en el último cuadro hasta que se vacían.
function abrirAviso(a) {
  if (!a) return; a._cierre = (a._cierre || 0) + 1; a.classList.remove('cierra'); a.getAnimations().forEach(x => x.cancel());
  if (!reduced()) a.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: T.aviso, easing: EASE });
}
function cerrarAviso(a) {
  if (!a) return; const n = a._cierre = (a._cierre || 0) + 1;
  const vaciar = () => { if (a._cierre !== n) return; a.innerHTML = ''; a.classList.remove('cierra'); a.getAnimations().forEach(x => x.cancel()); };
  if (reduced() || !a.firstElementChild) return vaciar();
  a.classList.add('cierra'); a.getAnimations().forEach(x => x.cancel());
  a.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(6px)' }], { duration: T.avisoFuera, easing: EASE, fill: 'forwards' }).finished.then(vaciar, () => {});
}
// Filas que cambian (editar reunión, medley): antes de redibujar se mide cada fila (por su canción); después cada una se
// desliza desde donde estaba. La nueva se abre (crece desde arriba y aparece) y queda resaltada; la borrada se cierra en
// su lugar mientras las de abajo suben. extras: [elemento, rectángulo de antes] que también se deslizan (lo de abajo).
function medirFilas(lista, objDe) {
  const m = new Map(); if (!lista || reduced()) return m;
  lista.querySelectorAll(':scope > li:not(.fantasma)').forEach((li, k) => { const o = objDe(li, k); if (o != null && !m.has(o)) m.set(o, { li, r: li.getBoundingClientRect() }); });
  return m;
}
function moverFilas(antes, lista, objDe, extras = []) {
  if (!lista || reduced() || !antes.size) return;
  const vistas = new Set(), desliza = (el, dy) => { if (Math.abs(dy) > 1) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: T.fila, easing: EASE }); };
  lista.querySelectorAll(':scope > li:not(.fantasma)').forEach((li, k) => {
    const o = objDe(li, k); if (o == null) return;
    const a = antes.get(o);
    if (!a) { li.style.transformOrigin = '50% 0'; li.animate([{ opacity: 0, transform: 'scaleY(.7)' }, { opacity: 1, transform: 'none' }], { duration: T.fila, easing: EASE }); resaltar(li); return; }
    vistas.add(o); desliza(li, a.r.top - li.getBoundingClientRect().top);
  });
  const lr = lista.getBoundingClientRect();
  antes.forEach((a, o) => {
    if (vistas.has(o) || a.li.classList.contains('ido')) return;   // 'ido': ya salió deslizándose con el dedo
    if (getComputedStyle(lista).position === 'static') lista.style.position = 'relative';
    const g = a.li.cloneNode(true); g.classList.add('fantasma'); g.setAttribute('aria-hidden', 'true'); g.inert = true;
    Object.assign(g.style, { position: 'absolute', left: (a.r.left - lr.left - lista.clientLeft) + 'px', top: (a.r.top - lr.top - lista.clientTop) + 'px',
      width: a.r.width + 'px', margin: '0', transformOrigin: '50% 0', pointerEvents: 'none', translate: '', opacity: '' });
    lista.append(g);
    g.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scaleY(.7)' }], { duration: T.filaFuera, easing: EASE, fill: 'forwards' }).finished.then(() => g.remove(), () => g.remove());
  });
  extras.forEach(([el, r]) => { if (el && r) desliza(el, r.top - el.getBoundingClientRect().top); });
}
// Resaltado corto (un fondo que aparece y se va en medio segundo): la fila agregada y lo que cambió al llegar datos por detrás.
function resaltar(el) {
  if (!el || reduced()) return;
  if (getComputedStyle(el).position === 'static') el.classList.add('resalta-pos');
  el.classList.add('resalta'); clearTimeout(el._rt); el._rt = setTimeout(() => el.classList.remove('resalta', 'resalta-pos'), T.resalta + 60);
}
// Lo que se compara al llegar datos por detrás (reunión: cada fila; canción: tono, título, datos y cada renglón).
const FIRMAS = [['.setlist > li', (el, k) => k], ['.stamp', () => 0], ['.lines [data-l]', el => el.dataset.l], ['#app > .title, .songhead .title', () => 0], ['#app > .meta, .songhead .meta', (el, k) => k]];
const textoDe = el => el.textContent.replace(/\s+/g, ' ').trim();
function firmas() {
  if (reduced() || !/^#\/(cancion|reunion)\//.test(location.hash)) return null;
  const m = new Map(); FIRMAS.forEach(([sel, k], n) => app.querySelectorAll(sel).forEach((el, i) => m.set(n + ':' + k(el, i), textoDe(el)))); return m;
}
function resaltarCambios(F) {
  if (!F) return;
  FIRMAS.forEach(([sel, k], n) => {
    const c = [...app.querySelectorAll(sel)].filter((el, i) => F.get(n + ':' + k(el, i)) !== textoDe(el) && enPantalla(el));
    if (n === 2 && c.length > 8) return;   // cambió el tono de toda la canción: alcanza con el recuadro del tono
    c.forEach(resaltar);
  });
}
// ✓ chico al guardar: aparece (crece apenas), queda un momento y se va más rápido. Sin animaciones no aparece (el aviso escrito sigue).
function listo() {
  if (reduced()) return;
  let el = document.getElementById('listo');
  if (!el) { el = document.createElement('div'); el.id = 'listo'; el.className = 'listo'; el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'; document.body.append(el); }
  el.getAnimations().forEach(a => a.cancel());
  el.animate([{ opacity: 0, transform: 'scale(.9)', easing: EASE }, { opacity: 1, transform: 'none', offset: .22 },
    { opacity: 1, transform: 'none', offset: .82, easing: EASE }, { opacity: 0, transform: 'scale(.96)' }], { duration: 1000 });
}
// Recuadro del tono (al transportar o "↺ Volver a X"): el de antes se desvanece en su lugar mientras el nuevo aparece.
function cruzarSello(viejo, rv, nuevo, dir) {
  if (reduced()) return;
  if (viejo && rv && rv.width) {
    Object.assign(viejo.style, { position: 'fixed', left: rv.left + 'px', top: rv.top + 'px', width: rv.width + 'px', height: rv.height + 'px', margin: '0', zIndex: '5', pointerEvents: 'none', boxSizing: 'border-box' });
    viejo.setAttribute('aria-hidden', 'true'); viejo.removeAttribute('id'); document.body.append(viejo);
    viejo.animate([{ opacity: 1 }, { opacity: 0 }], { duration: T.selloFuera, easing: EASE, fill: 'forwards' }).finished.then(() => viejo.remove(), () => viejo.remove());
  }
  nuevo?.animate([{ transform: `translateY(${dir > 0 ? 6 : -6}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: T.sello, easing: EASE });
}


function render() {
  // Versión nueva que llegó mientras había una copia para imprimir: se recarga recién al cambiar de pantalla.
  if (recargaPendiente) { location.reload(); return; }
  limpiarImpresion();
  guardarRuta();
  if (nivel(location.hash) === 0) ULTIMO0 = location.hash || INICIO;
  aplicarNuevos(true);
  transition(() => { scrollTo(0, 0); app.classList.remove('con-fab'); pantalla(); });
}
function pantalla() {
  const h = decodeURIComponent(location.hash.slice(1) || '/');
  const p = h.split('/').filter(Boolean);
  {
    if (!p.length || p[0] === 'inicio') return inicio();
    if (p[0] === 'canciones') return p[1] === 'cargar' ? cargar() : songList();
    if (p[0] === 'ajustes') return p[1] !== 'revisiones' ? settings() : p[2] === 'corregir' && CORRIGE ? cargar() : revisiones();
    if (p[0] === 'reuniones') return p[1] === 'nueva' ? newSes() : sesList();
    if (p[0] === 'historial') return historial();
    if (p[0] === 'cancion') { const s = songBy(p[1]); if (!s) return songList(); return p[2] ? openSheet(s, p[2], null) : pickMode(s); }
    if (p[0] === 'reunion') {
      const r = sesBy(p[1]); if (!r) return sesList();
      if (p[2] === 'editar') { if (!unlocked[r.id]) { setTimeout(() => go('#/reunion/' + r.id)); return openSes(r); } return p[3] != null ? parts(r, +p[3]) : editSes(r); }
      if (p[2] != null) return openSesSong(r, +p[2]);
      return openSes(r);
    }
    inicio();
  }
}

// Pantalla actual en el body (para los estilos): solo 'inicio' muestra el encabezado con Ajustes.
function setTabs(w) { document.body.dataset.screen = w || 'detail'; }

// ---------- Estado de conexión ----------
const statusEl = document.getElementById('status');
let VER = '';   // versión cargada ("v87 · motor @51"), junto a "Actualizado…" en Ajustes (v87)
function paintStatus() {
  const s = ds.status(), d = s.updatedAt ? new Date(s.updatedAt) : null;
  const hm = d ? String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') : '';
  const isToday = d && isoOf(d) === isoOf(new Date());
  const when = d ? (isToday ? 'hoy ' + hm : fmt(isoOf(d)).slice(0, 5)) : '';
  statusEl.dataset.online = s.online;
  statusEl.innerHTML = `<span class="dot" aria-hidden="true"></span><span class="info"><span>${s.online
    ? (d ? 'Actualizado ' + esc(when) : 'Conectado')
    : 'Sin conexión' + (d ? ' · datos del ' + esc(isToday ? 'hoy' : fmt(isoOf(d)).slice(0, 5)) : '')}</span>${VER ? `<span class="vapp" aria-label="Versión cargada">${esc(VER)}</span>` : ''}${s.source === 'demo' ? '<span class="demo">Modo demo</span>' : ''}</span>
    ${s.online ? `<button type="button" id="refresh"${ACTUALIZANDO ? ' disabled>Actualizando…' : '>Actualizar'}</button>` : ''}`;
  const b = document.getElementById('refresh');
  // Actualizar: datos del motor al momento (la planilla también) y, si hay una versión nueva de la app, la trae ya:
  // el service worker nuevo toma el control y la página se recarga sola en la misma pantalla.
  if (b) b.onclick = async () => { ACTUALIZANDO = true; paintStatus(); SWREG && SWREG.update().catch(() => {});
    try { await load(true); } finally { ACTUALIZANDO = false; paintStatus(); render(); } };
}
addEventListener('online', paintStatus); addEventListener('offline', paintStatus);

// ---------- Componentes ----------
// Una versión de un título con varias (otro intérprete o variante): el título sin variante y, abajo, cuál es.
// v135 (Lautaro): el paréntesis (Simple, New…) va al lado del título, no abajo como si fuera el intérprete.
const songItem = ({ s, snip, who, ver }, attr) => (ver && (ver === s.titulo.replace(VARIANTE, '') || varianteDe(s)) && (ver = varianteDe(s) ? interp(s) : ''), ver && ver === interp(s) && (ver = ''), `<li><button type="button" ${attr}="${esc(s.id)}" class="row${ver ? ' ver' : ''}">
  <span class="row-main"><b>${esc(ver && !varianteDe(s) ? s.titulo.replace(VARIANTE, '') : s.titulo)}${s.estado === 'nueva' ? ' <span class="nueva">Nueva</span>' : ''}</b><small>${ver ? `<span class="vn">${esc(ver)}</span>` + (who ? ' · ' + esc(who) : snip ? ' · “' + esc(snip) + '”' : '') : who ? esc(who) : snip ? '“' + esc(snip) + '”' : esc(interp(s))}</small></span>
  <span class="key">${esc(escrito(s, menorRel(s) ? enMenor(tonoInicial(s)) : /^[A-G][#b]?m/.test(s.tono || '') && !s.medley ? ['Cm', 'C#m', 'Dm', 'Ebm', 'Em', 'Fm', 'F#m', 'Gm', 'G#m', 'Am', 'Bbm', 'Bm'][KEYS.indexOf(tonoInicial(s))] || tonoInicial(s) : tonoInicial(s)))}</span></button></li>`);   // versión sin nombre propio: sin repetir el título abajo (v134)

// Flecha de volver: sube un nivel, al padre de la pantalla actual, y dice adónde ("← Inicio", "← Reuniones").
const back = (h = padre(location.hash) || INICIO) => {
  return `<a class="back" href="${esc(h)}" data-back><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg><span>${esc(nombreDe(h))}</span></a>`; };

function personSelect(attr, val) {
  return `<select ${attr}>${PERS.map(p => `<option${p === val ? ' selected' : ''}>${esc(p)}</option>`).join('')}<option value="__new">+ Agregar otro nombre…</option></select>`;
}
function wirePerson(sel, onSet) {
  let prev = sel.value;
  sel.addEventListener('change', () => {
    if (sel.value !== '__new') { prev = sel.value; onSet(sel.value); return; }
    const box = document.createElement('span'); box.className = 'newp';
    box.innerHTML = '<input placeholder="Nombre" autocomplete="off" aria-label="Nombre nuevo"><button type="button">OK</button><button type="button" aria-label="Cancelar">✕</button>';
    sel.replaceWith(box); const [inp, ok, cx] = box.children; inp.focus();
    const done = v => {
      if (v) {
        if (!PERS.includes(v)) PERS.push(v);
        if (![...sel.options].some(o => o.value === v)) { const o = document.createElement('option'); o.textContent = v; sel.insertBefore(o, sel.lastElementChild); }
        sel.value = v; prev = v; onSet(v);
      } else sel.value = prev;
      box.replaceWith(sel);
    };
    ok.onclick = async () => done(await ds.addPersona(inp.value)); cx.onclick = () => done('');
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); ok.click(); } if (e.key === 'Escape') cx.click(); };
  });
}
const ICON = {
  mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8"/></svg>',
  piano: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="4" width="19" height="16" rx="2.5"/><path d="M8.8 14v6M15.2 14v6"/><rect class="bk" x="7.3" y="4" width="3" height="10" rx=".6"/><rect class="bk" x="13.7" y="4" width="3" height="10" rx=".6"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  chev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
  reloj: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/></svg>',
  // Historial (botón flotante de Reuniones, v89): calendario con una marca de "ya pasó".
  hist: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4M8.5 15.5l2.5 2.5 4.5-4.5"/></svg>',
};
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const dateBlock = f => { const [y, m, d] = (f || '').split('-'); return f ? `<span class="dblock" aria-label="${esc(fmt(f))}"><b>${+d}</b><small>${MESES[+m - 1]}</small></span>` : '<span class="dblock"></span>'; };
const modeChooser = () => `<div class="mode">
  <button type="button" data-mode="c">${ICON.mic}<span class="mode-t">Cantante</span><small>Canto: solo la letra, grande</small></button>
  <button type="button" data-mode="m">${ICON.piano}<span class="mode-t">Músico</span><small>Toco: acordes y cambio de tono</small></button></div>`;

// ---------- Inicio (nivel 0) ----------
// La próxima reunión (se toca y entra directo) y, abajo, las novedades. Canciones y Reuniones están en la barra de abajo.
const proxima = () => { const today = isoOf(new Date()); return [...SES].filter(r => r.fecha >= today).sort((a, b) => a.fecha.localeCompare(b.fecha))[0]; };
function inicio() {
  contarRevisiones();
  setTabs('inicio');
  const today = isoOf(new Date()), next = proxima();
  const daysTo = next ? Math.round((new Date(next.fecha + 'T00:00') - new Date(today + 'T00:00')) / 864e5) : 0;
  const when = !next ? '' : daysTo === 0 ? 'Hoy' : daysTo === 1 ? 'Mañana' : daysTo < 7 ? 'Este ' + diaDe(next.fecha).toLowerCase() : 'Próxima reunión';
  const hero = next ? `<button type="button" class="next" id="next">
      <span class="next-top"><span class="next-when">${esc(when)}</span><span class="next-date">${esc(fmt(next.fecha))}</span></span>
      <span class="next-name">${esc(nombreSes(next))}</span>
      <span class="next-who">Dirige ${esc(next.director)}</span>
      <span class="next-songs">${sinNotas(next.canciones).slice(0, 5).map(c => `<span><i>${esc(c.tono)}</i>${esc(tituloItem(c))}</span>`).join('')}
        ${sinNotas(next.canciones).length > 5 ? `<span class="more">y ${sinNotas(next.canciones).length - 5} más</span>` : ''}${sinNotas(next.canciones).length ? '' : '<span class="more">Todavía sin canciones</span>'}</span>
      <span class="next-go">Abrir la reunión ${ICON.chev}</span></button>` : '';
  // v157: sin los accesos (están en la barra de abajo). Abajo de la reunión, lo nuevo o actualizado (ver novedades).
  const nov = novedades().slice(0, 8);
  app.innerHTML = !hero && !nov.length ? '<p class="vacio-ini">No hay nada que ver aquí.</p>' : `${hero}
  ${nov.length ? `<h3 class="novh">Novedades</h3><ul class="nov">${nov.map(s => `<li><a href="#/cancion/${esc(s.id)}"><span><b>${esc(s.titulo)}</b><small>${s.nov.tipo === 'nueva' ? 'Canción nueva' : 'Canción actualizada'}</small></span><time>${esc(cuandoNov(s.nov.f))}</time></a></li>`).join('')}</ul>` : ''}`;
  $('#next') && ($('#next').onclick = () => { desdeInicio(next.id); go('#/reunion/' + next.id); });
}

// ---------- Canciones ----------
// Flecha "Volver arriba" (v129, pedido por Lautaro): en la lista de Canciones, cuando ya se bajó un poco; arriba están
// el buscador y "+ Cargar canción".
// v130: centrada y justo abajo del buscador (que queda fijo arriba al bajar); puede tapar una canción.
const verArriba = () => { const b = $('#arriba'); if (!b) return; b.hidden = scrollY < 400;
  const sb = $('.searchbox'); if (!b.hidden && sb) b.style.top = Math.max(8, Math.round(sb.getBoundingClientRect().bottom) + 8) + 'px'; };
addEventListener('scroll', verArriba, { passive: true });
const verVolver = () => { const b = $('#volverf'); if (b) b.hidden = scrollY < 250; };
addEventListener('scroll', verVolver, { passive: true });
function songList() {
  setTabs('c');
  app.innerHTML = `<h2 class="title">Canciones</h2><p class="cuenta">${buscar('').length} canciones</p><div class="searchbox">${ICON.search}<input type="search" id="q" placeholder="Buscar canción, frase o director" value="${esc(lastQ)}" aria-label="Buscar canciones" autocomplete="off"></div>
  <button type="button" class="cargarb" id="cg">+ Cargar canción</button>
  <ul class="list" id="res"></ul>
  <button type="button" class="fab arriba" id="arriba" aria-label="Volver arriba" title="Volver arriba" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg></button>`;
  if ($('#cg')) $('#cg').onclick = () => go('#/canciones/cargar');
  $('#arriba').onclick = () => scrollTo({ top: 0, behavior: reduced() ? 'auto' : 'smooth' });
  verArriba();
  const q = $('#q'), res = $('#res');
  const paint = () => {
    lastQ = q.value;
    const f = buscar(q.value);
    // Coinciden por nombre arriba; solo por letra abajo (rank 1), con una línea entre los dos grupos si hay de los dos.
    res.innerHTML = f.map((x, i) => (i && x.rank === 1 && f[i - 1].rank !== 1 ? '<li class="sep-letra" role="separator"></li>' : '') + songItem(x, 'data-id')).join('') || '<li class="empty">No hay canciones con ese nombre, frase ni director. Probá con otra palabra.</li>';
    if (!reduced()) res.animate([{ opacity: .35 }, { opacity: 1 }], { duration: 160, easing: EASE });
  };
  q.oninput = paint; paint();
  res.onclick = e => { const b = e.target.closest('[data-id]'); if (b) { desdeRev(''); } if (b) go('#/cancion/' + b.dataset.id); };
}

function pickMode(s) {
  setTabs(null);
  const { last, per } = summary(versiones(s.id), REG, SES, songBy), names = Object.keys(per);
  const hist = !last && !names.length ? '<div class="hist empty">Sin registros todavía.</div>'
    : `<div class="hist">${last ? `<div class="hist-row"><span>Última vez</span><b>${esc(fechaLarga(last.f))}</b> · ${last.q ? esc(last.q) : '<i>sin registrar quién</i>'}</div>
       <div class="hist-row"><span>Tono última vez</span><b class="kc">${esc(last.t)}</b></div>` : ''}
       ${names.length ? `<div class="hist-row pp"><label><span>Tono por persona</span> <select id="pp"><option value="">Elegir…</option>${names.map(p => `<option>${esc(p)}</option>`).join('')}</select></label><span id="ppo" aria-live="polite"></span></div>` : ''}</div>`;
  app.innerHTML = `${back()}
  <header class="songhead"><div><h2 class="title">${esc(s.titulo)}</h2><p class="meta">${[esc(interp(s)), `${tonoMeta(s)}${s.bpm ? ' · ' + esc(s.bpm) + ' BPM' : ''}`].filter(Boolean).join(' · ')}${escuchar(s)}</p>${s.estado === 'nueva' ? `<p class="meta nueva-m"><span class="nueva">Nueva · sin revisar</span>${s.sinAcordes ? ' Sin acordes todavía.' : ''}</p>` : ''}</div>${stamp(escrito(s, shOrig(s) ? keyAt(s, shOrig(s)) : s.tono), shOrig(s) ? (s.tonoOriginal ? 'Tono original' : 'Tono habitual') : !REP[s.id] ? (s.tonoOriginal && s.tono === String(s.tonoOriginal).split(/\s*[-→]\s*/)[0] ? 'Tono original' : 'Tono') : REP[s.id].regla === 1 ? 'Tono original' : REP[s.id].regla === 2 ? 'Tono más usado' : 'Tono original no registrado')}</header>
  <p class="ask">¿Cómo la vas a usar?</p>${modeChooser()}${hist}${fichaDatos(s)}${zonaBorrar(s)}`;
  activarBorrar(s);
  $$('[data-mode]').forEach(b => b.onclick = () => go(`#/cancion/${s.id}/${b.dataset.mode}`));
  $$('[data-dato]').forEach(b => b.onclick = () => editarDato(s, b.dataset.dato));
  $('[data-nombre]')?.addEventListener('click', () => renombrar(s));
  const pp = $('#pp');
  if (pp) pp.onchange = () => {
    const x = per[pp.value];
    $('#ppo').innerHTML = x ? `<b class="kc">${esc(x.t)}</b> <span class="sub">${x.f ? '· ' + esc(fechaLarga(x.f)) : '· sin fecha'}${x.n > 1 ? ' · ' + x.n + ' veces' : ''}</span>` : '';
  };
}

// ---------- Datos de la canción (intérprete, tono original, BPM), globales: si está vacío lo completa cualquiera
// (sin nombre ni clave); si ya tiene valor, solo el admin con la sesión iniciada. Historial con fecha y hora. ----------
// Links para "▶ Escuchar" (v126, pedido por Lautaro): YouTube (s.link) y Spotify (s.spotify).
// v127 (Lautaro: "cualquiera puede agregar, no cualquiera puede modificar"): cargar un link pide la sesión de Google y queda a
// nombre de esa cuenta (s.linkDe[c] = { h: hash corto del email, n: nombre }). Solo esa cuenta o un admin lo cambia;
// los demás tocan "Pedir cambio" y el pedido le llega a quien lo cargó (Ajustes) y a los admins (Revisiones pendientes).
// v128: todo eso desde el botón "▶ Escuchar" / "+ Link" del encabezado; quién lo cargó se ve solo en el historial.
const CAMPOS = { interprete: 'Intérprete', tonoOriginal: 'Tono original', bpm: 'BPM', link: 'YouTube', spotify: 'Spotify' };
const ES_LINK = c => c === 'link' || c === 'spotify';
const valorDato = (s, c) => c === 'interprete' ? interp(s) : s[c] == null ? '' : String(s[c]);
const sesionG = () => DEMO || (!!ADMIN && ADMIN.exp * 1000 > Date.now() + 60000);
const esMioLink = (s, c) => !!(s.linkDe && s.linkDe[c] && MI_H && s.linkDe[c].h === MI_H);
// Dato propio en Revisiones pendientes (05-12-2026): el Usuario lo puede corregir. AUTOR marca este dispositivo (sin cuenta).
const AUTOR = (() => { try { let a = localStorage.getItem('cancionero-autor'); if (!a) localStorage.setItem('cancionero-autor', a = Math.random().toString(36).slice(2, 14)); return a; } catch (e) { return ''; } })();
const MIS_PEND = (() => { try { return JSON.parse(localStorage.getItem('cancionero-mis-datos') || '{}'); } catch (e) { return {}; } })();
// shortcut: no se entera de que un Admin lo aprobó; ahí el ✎ sigue y el motor lo rechaza con su mensaje.
const esMioPend = (s, c) => !!valorDato(s, c) && MIS_PEND[s.id + '|' + c] === valorDato(s, c);
const puedeLink = (s, c) => !valorDato(s, c) || esAdmin() || esMioLink(s, c);
function botonDato(s, c, n) {
  const v = valorDato(s, c);
  if (c === 'interprete' && s.interpreteDePlanilla) return '';
  if (v && !esAdmin() && !esMioPend(s, c)) return '';
  return `<button type="button" class="edd" data-dato="${c}" aria-haspopup="dialog" aria-label="${v ? 'Cambiar' : 'Completar'} ${n.toLowerCase()}" title="${v ? (esAdmin() ? 'Cambiar (admin)' : 'Corregir') : 'Completar'}">✎</button>`;
}
function fichaDatos(s) {
  const h = s.datosCambios || [];
  const nw = esAdmin() && puedeEditarWord(s) ? `<div class="dato"><dt>Nombre</dt><dd>${esc(baseWord(s))}</dd><button type="button" class="edd" data-nombre aria-haspopup="dialog" aria-label="Cambiar el nombre" title="Cambiar el nombre (admin)">✎</button></div>` : '';
  // Varios Word de la misma versión en otro tono (05-12-2026, "Santo, Santo, Santo" [C] y [Eb]): se puede abrir cualquiera.
  const ws = (GR[s.id] || []).map(songBy).filter(Boolean);
  const ow = ws.length > 1 ? `<div class="dato"><dt>Word</dt><dd>${ws.map(x => x.id === s.id ? `<b>[${esc(x.tono)}]</b>` : `<a href="#/cancion/${encodeURIComponent(x.id)}" aria-label="Abrir el Word en ${esc(x.tono)}">[${esc(x.tono)}]</a>`).join(' ')}</dd></div>` : '';
  return `<section class="datos" aria-label="Datos de la canción"><h3>Datos de la canción</h3><dl>${nw}${ow}${Object.entries(CAMPOS).filter(([c]) => !ES_LINK(c)).map(([c, n]) =>
    `<div class="dato"><dt>${n}</dt><dd>${valorDato(s, c) ? esc(valorDato(s, c)) : '<i>sin cargar</i>'}</dd>${botonDato(s, c, n)}</div>`).join('')}</dl>
    ${h.length ? `<details class="ach"><summary>Historial de cambios (${h.length})</summary><ul>${h.map(x => `<li>${esc(fechaHora(x.fecha))}${x.quien ? ' · ' + esc(x.quien) : ''}${x.admin ? ' · admin' : ''}:${esc(CAMPOS[x.campo] || x.campo)} «${esc(x.antes ?? '') || '—'}» → «${esc(x.despues ?? '') || '—'}»</li>`).join('')}</ul></details>` : ''}</section>`;
}
function editarDato(s, c) {
  // Una versión de la planilla (mismo Word): sus datos están en su fila; los cambia el Dueño o un Admin y van ahí (05-12-2026).
  if (s.verDe && !esAdmin()) { toast('Los datos de esta versión los cambia un administrador.'); return; }
  const n = CAMPOS[c], antes = valorDato(s, c);
  const w = document.createElement('div'); w.className = 'tsheetw';
  w.innerHTML = `<div class="veil"></div><div class="tsheet" role="dialog" aria-modal="true" aria-labelledby="dd-t"><div class="bar"></div>
    <h3 id="dd-t">${n} de ${esc(s.titulo)}</h3>
    <p>${ES_LINK(c) ? (antes ? (esMioLink(s, c) ? 'Lo cargaste vos: lo podés cambiar o borrar.' : 'Lo cambiás como admin.') : 'Lo cargás para todos y queda a tu nombre: después solo vos (o un admin) lo cambia.') : antes ? (esAdmin() ? 'Lo cambiás como admin.' : 'Lo cargaste vos y sigue en revisión: lo podés corregir.') : 'Lo completás para todos.'} Queda en el historial con la fecha y la hora.${c === 'tonoOriginal' ? ' Es el tono del intérprete; si modula, separalo con guiones (E-F).' : c === 'link' ? ' Pegá el link del video (youtube.com o youtu.be).' : c === 'spotify' ? ' Pegá el link de la canción (open.spotify.com).' : ''}</p>
    <label class="acn">${n}<input id="dd-v" value="${esc(antes)}" ${c === 'bpm' ? 'inputmode="numeric" maxlength="3"' : ES_LINK(c) ? 'type="url" inputmode="url" maxlength="300"' : 'maxlength="80"'} autocomplete="off"></label>
    <p class="err" id="dd-err" hidden></p><p id="dd-c" hidden></p>
    <button type="button" class="ok primary" id="dd-ok">Guardar</button>
    <button type="button" class="ok" id="dd-x">Cancelar</button></div>`;
  app.append(w);
  const q = x => w.querySelector(x), err = q('#dd-err'), v = q('#dd-v'), ok = q('#dd-ok'), conf = q('#dd-c');
  const fallo = m => { err.textContent = m; err.hidden = false; };
  const cerrar = () => { cerrarHoja(w); document.removeEventListener('keydown', tecla); const b = $(ES_LINK(c) ? '[data-escuchar]' : `[data-dato="${c}"]`); if (b) b.focus({ preventScroll: true }); };
  const tecla = ev => { if (ev.key === 'Escape') cerrar(); };
  document.addEventListener('keydown', tecla);
  q('.veil').onclick = cerrar; q('#dd-x').onclick = cerrar; v.focus(); abrirHoja(w);
  let paso = 0;
  ok.onclick = async () => {
    err.hidden = true;
    const val = v.value.trim();
    if (c === 'bpm' && val && !(+val >= 20 && +val <= 400)) return fallo('El BPM va de 20 a 400.');
    if (c === 'tonoOriginal' && val && !/^[A-G][#b]?m?(\s*[-–]\s*[A-G][#b]?m?)*$/.test(val)) return fallo('Escribí el tono en cifrado americano (por ejemplo Eb, F#m o E-F).');
    if (c === 'link' && val && !LINK_YT.test(val)) return fallo('No es un link de YouTube (por ejemplo https://youtu.be/… o https://www.youtube.com/watch?v=…).');
    if (c === 'spotify' && val && !LINK_SP.test(val)) return fallo('No es un link de Spotify (por ejemplo https://open.spotify.com/track/…).');
    if (val === antes) { cerrar(); toast('No cambiaste nada.'); return; }
    if (antes && !esAdmin() && !(ES_LINK(c) && esMioLink(s, c)) && !esMioPend(s, c)) { fallo(ES_LINK(c) ? 'Ese link lo cargó otra persona: podés pedir que lo cambien.' : 'Ese dato ya está cargado: solo el admin lo puede cambiar.'); return; }
    // Confirmación antes de guardar (lo ven todos).
    const nom = c === 'bpm' ? 'BPM' : ES_LINK(c) ? 'link de ' + n : n.toLowerCase();
    if (!paso) { paso = 1; v.disabled = true; ok.hidden = q('#dd-x').hidden = true;
      conf.hidden = false; conf.innerHTML = confirmHTML(antes ? `¿Cambiar el ${nom} de <b>${esc(antes)}</b> a <b>${esc(val || '(vacío)')}</b>?` : `¿Guardar <b>${esc(val)}</b> como ${nom}?`, 'Sí, guardar');
      q('#n').onclick = cerrar; q('#y').onclick = ok.onclick; q('#y').focus(); abrirAviso(conf); return; }
    w.querySelectorAll('button').forEach(b => b.disabled = true); ok.textContent = 'Guardando…'; if (q('#y')) q('#y').textContent = 'Guardando…';
    try {
      // Dueño/Admin siempre con su sesión: lo que guardan va también a la planilla (motor, Planilla.js).
      const x = await ds.editarDatos({ cancion: rid(s), campos: { [c]: c === 'bpm' ? (val ? +val : null) : val }, idToken: (antes || ES_LINK(c) || esAdmin()) && ADMIN ? ADMIN.token : undefined, version: s.verDe ? s.verI : undefined, autor: AUTOR });
      const nuevo = s.verDe ? { [c]: c === 'bpm' ? (val ? +val : null) : val } : { interprete: x.interprete, tonoOriginal: x.tonoOriginal, bpm: x.bpm, link: x.link, spotify: x.spotify, linkDe: x.linkDe, datosCambios: x.datosCambios };
      if (!esAdmin()) { MIS_PEND[s.id + '|' + c] = valorDato(Object.assign({}, s, nuevo), c); try { localStorage.setItem('cancionero-mis-datos', JSON.stringify(MIS_PEND)); } catch (e) {} }
      Object.assign(s, nuevo); if (!s.verDe) recordarDatos(s.id, nuevo); else if (c === 'interprete') s.verI = val;
      if (c === 'tonoOriginal' || c === 'interprete') armarGrupos();
      cerrar(); if (ES_LINK(c)) { const y = scrollY; render(); scrollTo(0, y); } else pickMode(s); toast((ES_LINK(c) ? 'Link de ' + n : n) + ' guardado.'); listo();
    } catch (x) { w.querySelectorAll('button').forEach(b => b.disabled = false); if (q('#y')) q('#y').textContent = 'Sí, guardar'; fallo(x.message || 'No se pudo guardar.'); }
  };
}

// Cambiar el nombre (04-12-2026; Dueño y Administrador): lo que va antes del [tono] en el nombre del Word. La canción
// conserva su id, reuniones e historial; el motor reescribe el Word y copia a la canción los datos de la fila de la planilla.
const baseWord = s => { const f = String(s.fuente || '').replace(/\.docx$/i, ''), i = f.indexOf('['); return (i > 0 ? f.slice(0, i) : f).trim(); };
function renombrar(s) {
  const antes = baseWord(s), cw = cambiosAlGuardar(s.lineas);
  const resto = String(s.fuente || '').replace(/\.docx$/i, '').slice(antes.length).trim();
  const w = document.createElement('div'); w.className = 'tsheetw';
  w.innerHTML = `<div class="veil"></div><div class="tsheet" role="dialog" aria-modal="true" aria-labelledby="rn-t"><div class="bar"></div>
    <h3 id="rn-t">Cambiar el nombre</h3>
    <p>Cambia el nombre del Word en "Letra y Acordes"${resto ? ` (${esc(resto)} queda igual)` : ''}. La canción sigue en sus reuniones y su historial. El Word anterior va a la papelera del Drive (30 días).${ADMIN.rol === 'admin' ? ' El dueño recibe un aviso.' : ''}${cw.length ? ' Ojo, el Word cambia además en: ' + esc(cw.join(' ')) : ''}</p>
    <label class="acn">Nombre<input id="rn-v" value="${esc(antes)}" maxlength="120" autocomplete="off"></label>
    <p class="err" id="rn-err" role="alert" hidden></p>
    <button type="button" class="ok primary" id="rn-ok">Guardar</button>
    <button type="button" class="ok" id="rn-x">Cancelar</button></div>`;
  app.append(w);
  const q = x => w.querySelector(x), v = q('#rn-v'), ok = q('#rn-ok'), err = q('#rn-err');
  const fallo = m => { err.textContent = m; err.hidden = false; };
  const cerrar = () => { cerrarHoja(w); document.removeEventListener('keydown', tecla); $('[data-nombre]')?.focus({ preventScroll: true }); };
  const tecla = ev => { if (ev.key === 'Escape') cerrar(); };
  document.addEventListener('keydown', tecla);
  q('.veil').onclick = cerrar; q('#rn-x').onclick = cerrar; v.focus(); abrirHoja(w);
  ok.onclick = async () => {
    err.hidden = true;
    const val = v.value.replace(/\s+/g, ' ').trim();
    if (!val) return fallo('Escribí el nombre.');
    if (/[[\]/\\:*?"<>|]/.test(val)) return fallo('El nombre no puede tener [ ] / \\ : * ? " < > |.');
    if (val === antes) { cerrar(); toast('No cambiaste nada.'); return; }
    w.querySelectorAll('button,input').forEach(b => b.disabled = true); ok.textContent = 'Guardando…';
    try {
      const r = await ds.renombrarCancion(ADMIN.token, rid(s), val);
      cerrar(); actualizarCancion(r.cancion); pickMode(songBy(s.id) || s); toast('Nombre cambiado.'); listo();
    } catch (x) { w.querySelectorAll('button,input').forEach(b => b.disabled = false); ok.textContent = 'Guardar'; if (x.code === 'admin') setAdmin(null); fallo(x.message || 'No se pudo cambiar el nombre.'); }
  };
}

/** "Pedir cambio" de un link que cargó otra persona: el link nuevo (o vacío = que lo quiten) y por qué. */
function pedirCambioLink(s, c) {
  const n = CAMPOS[c], de = s.linkDe && s.linkDe[c] ? s.linkDe[c].n : '';
  const w = document.createElement('div'); w.className = 'tsheetw';
  w.innerHTML = `<div class="veil"></div><div class="tsheet" role="dialog" aria-modal="true" aria-labelledby="pc-t"><div class="bar"></div>
    <h3 id="pc-t">Pedir cambio del link de ${n}</h3>
    <p>${de ? `Lo cargó ${esc(de)}: le llega tu pedido a esa persona y a los administradores.` : 'Le llega a los administradores.'} El link no cambia hasta que lo acepten.</p>
    <label class="acn">Link nuevo (vacío = que lo quiten)<input id="pc-v" type="url" inputmode="url" maxlength="300" autocomplete="off"></label>
    <label class="acn">¿Por qué? (opcional)<textarea id="pc-m" rows="2" maxlength="300" placeholder="Por ejemplo: es otra versión"></textarea></label>
    <p class="err" id="pc-err" hidden></p>
    <button type="button" class="ok primary" id="pc-ok">Enviar pedido</button>
    <button type="button" class="ok" id="pc-x">Cancelar</button></div>`;
  app.append(w);
  const q = x => w.querySelector(x), err = q('#pc-err'), v = q('#pc-v'), ok = q('#pc-ok');
  const fallo = m => { err.textContent = m; err.hidden = false; };
  const cerrar = () => { cerrarHoja(w); document.removeEventListener('keydown', tecla); const b = $('[data-escuchar]'); if (b) b.focus({ preventScroll: true }); };
  const tecla = ev => { if (ev.key === 'Escape') cerrar(); };
  document.addEventListener('keydown', tecla);
  q('.veil').onclick = cerrar; q('#pc-x').onclick = cerrar; v.focus(); abrirHoja(w);
  ok.onclick = async () => {
    err.hidden = true; const val = v.value.trim();
    if (c === 'link' && val && !LINK_YT.test(val)) return fallo('No es un link de YouTube (por ejemplo https://youtu.be/…).');
    if (c === 'spotify' && val && !LINK_SP.test(val)) return fallo('No es un link de Spotify (por ejemplo https://open.spotify.com/track/…).');
    if (val === valorDato(s, c)) return fallo('Es el mismo link que ya está.');
    if (DEMO || !ds.pedirCambioLink) { cerrar(); toast('En el modo demo no se mandan pedidos.'); return; }
    ok.disabled = true; ok.textContent = 'Enviando…';
    try { const r = await ds.pedirCambioLink(ADMIN.token, rid(s), c, val, q('#pc-m').value);
      cerrar(); toast(r && r.ya ? 'Ya lo habías pedido: está esperando respuesta.' : 'Pedido enviado.'); }
    catch (x) { ok.disabled = false; ok.textContent = 'Enviar pedido'; if (x.code === 'cuenta') setAdmin(null); fallo(x.message || 'No se pudo enviar.'); }
  };
}

/** Confirmación única de la app: pregunta arriba; abajo, juntos y a la derecha, "No" (neutro) y el "Sí, …" (rojo si borra). */
const confirmHTML = (preg, si, peligro) => `<div class="askf confirm${peligro ? ' peligro' : ''}" role="alertdialog" aria-label="Confirmar"><p class="cq">${preg}</p><div class="cbtn"><button type="button" class="neutro" id="n">No</button><button type="button" class="${peligro ? 'danger' : 'primary'}" id="y">${esc(si)}</button></div></div>`;
const stamp = (k, label) => `<div class="stamp" title="${esc(label)}"><span class="stamp-k">${esc(k)}</span><span class="stamp-l">${esc(label)}</span></div>`;

// ---------- Hoja (músico / cantante) ----------
function openSheet(s, mode, ctx) {
  setTabs(null);
  // Al redibujar con datos nuevos (redibujar()), la misma canción conserva el tono elegido; si en la reunión le
  // cambiaron el tono o la canción, arranca en el nuevo.
  const keep = MANTENER && MANTENER.hash === location.hash && MANTENER.k === claveVista(s, ctx) ? MANTENER : null; MANTENER = null;
  view = { song: s, mode: mode === 'c' ? 'c' : 'm', shift: keep ? keep.shift : ctx ? ctx.shift : (view.song === s ? view.shift : shOrig(s)), ctx };
  drawSheet();
}

/**
 * Grupo de cada acorde de una línea: 'p' = acordes puente (paréntesis al final de la parte), 'm' = [ ] (modular),
 * 'r' = { } (repetir), null = acorde común. Los paréntesis dentro de la línea, como (C - G), son comunes.
 */
function gruposAcordes(toks, puente) {
  const g = [], par = []; let cur = null, ini = -1;
  toks.forEach((t, i) => {
    if (cur == null && t) { const c = t[0]; if (c === '[') cur = 'm'; else if (c === '{') cur = 'r'; else if (c === '(') { cur = '('; ini = i; } }
    g.push(cur);
    if (cur && t && t.includes({ m: ']', r: '}', '(': ')' }[cur])) { if (cur === '(') par.push([ini, i]); cur = null; }
  });
  if (cur === '(') par.push([ini, toks.length - 1]);
  const ult = par[par.length - 1];
  const esPuente = !!(puente && ult) && g.slice(ult[1] + 1).every((x, j) => x === 'm' || x === 'r' || !/[A-G]/.test(toks[ult[1] + 1 + j] || ''));
  return g.map((x, i) => x === '(' ? (esPuente && i >= ult[0] && i <= ult[1] ? 'p' : null) : x);
}
/** Transporta un "token" de acordes ("[B/C#-E/C#", "{A", "(D/F#", "(Para repetir coro: C#/F)"): solo las partes que son acordes. */
const xpose = (T, tok) => tok.split(/([-–|\s])/).map(p => CHORD.test(p.replace(/[{}]/g, '')) ? T.chord(p) : p).join('');

/**
 * Hoja de un ítem (canción o medley) en HTML: cada parte en su tono (SPEC §7, tono por parte), con puentes,
 * transiciones, [ ] / { } e indicador de cambio de tono. Lo usan la vista y la impresión.
 * item: { id | tipo: 'medley', canciones, tono, arr?, modulante? }.
 */
// Dinámicas del director (prueba-guia), sin nombre; se ven siempre (Cantante y Músico) y se imprimen:
// - en el título de una parte (e.din);
// - renglones propios, todos los que haga falta: antes de una parte (e.dinAntes[]) o al final de la canción (item.dinFin[]).
const dinH = (t, cls = '') => t ? `<p class="din${cls}">▸ ${esc(t)}</p>` : '';
const dlH = L => (L || []).map(t => dinH(t, ' dl')).join('');
function sheetRows(item, mus, vari, ed) {
  const songs = {}; (item.tipo === 'medley' ? (item.canciones || []).map(c => c.id) : [item.id]).forEach(id => { const s = songBy(id); if (s) songs[id] = s; });
  const R = tonosDelItem(item, songs), medley = item.tipo === 'medley';
  const TR = (tono, sh) => transposer({ tono: tono || item.tono || 'C' }, sh || 0, P.not);
  const p0 = R.partes.find(p => !p.transicion), kd = showKey(((k) => !medley && menorRel(songs[item.id]) ? enMenor(k) : k)(p0 ? TR(p0.escrito, p0.sh).key : item.tono), P.not);
  const seen = new Set(), info = []; let antCancion = null;

  const rows = R.partes.map((p, k) => dlH(R.arr[k] && R.arr[k].dinAntes) + ((p, k) => {
    const e = R.arr[k], s = songs[p.cancion]; if (!s) return '';
    let sep = '';
    if (medley && p.cancion !== antCancion) sep = `<div class="medsep">${esc(s.titulo)}</div>`;
    antCancion = p.cancion;
    if (p.transicion && !p.ver) return sep;                    // transición oculta (no cambia el tono)
    // Un bloque que solo trae "(Baja a F#)" repite el anterior con el mismo nombre: sus líneas, en el tono de esta parte.
    const b = e.src != null ? contenidoDe(s, e.src) : null, escr = b && b.sec && b.sec.tono || p.escrito;
    const shT = escr === p.escrito ? p.sh : intervalo(escr, p.tono), T = TR(escr, shT);
    const TG = { p: TR(p.puente.escrito, p.puente.sh), m: TR(p.modula.escrito, p.modula.sh), r: T };
    const VER = { p: p.puente.ver, m: p.modula.ver, r: p.repite.ver };
    // En Músico, una parte repetida en el mismo tono va solo con su título; en otro tono, completa.
    // Acordes editados por los músicos para esta reunión (e.lineas, en el tono escrito); si no, los del Word.
    const base_ = e.lineas || (b && b.lines);
    const clave = p.cancion + '#' + (b ? b.id : e.src) + (e.lineas ? '~' + JSON.stringify(e.lineas) : '') + '@' + tonoMas(p.tono, 0);
    let ls = base_ && !(mus && seen.has(clave)) ? base_ : [];
    if (base_) seen.add(clave);
    info[k] = { escr, sh: shT, tono: p.tono, lines: base_ || [] };
    ls = ls.filter(l => (mus || (l.t !== 'ch' && l.t !== 'mix')) && !(l.t === 'ly' && SUBA.test(l.v.trim())))
      .filter((l, i, a) => l.t !== 'blank' || (i > 0 && a[i - 1].t !== 'blank'));
    while (ls.length && ls[0].t === 'blank') ls.shift();
    while (ls.length && ls[ls.length - 1].t === 'blank') ls.pop();

    // Línea de acordes (ch / mix) con grupos puente, [ ] o { }: cada grupo se transporta o se oculta.
    const textoCh = l => {
      if (!(l.puente || l.modula || l.repite)) return T.line(l.v, l.t === 'mix');
      const parts = l.v.split(/(\s+)/), toks = parts.map(x => /^\s*$/.test(x) ? '' : x), g = gruposAcordes(toks, l.puente);
      let out = '', pend = 0;
      parts.forEach((x, i) => {
        if (!x) return;
        if (/^\s+$/.test(x)) { out += ' '.repeat(Math.max(1, x.length - pend)); pend = 0; return; }
        if (g[i] && !VER[g[i]]) { pend = 0; return; }
        const n = l.t === 'mix' && !g[i] ? T.line(x, true) : xpose(g[i] ? TG[g[i]] : T, x);
        pend = Math.max(0, n.length - x.length); out += n;
      });
      return out.replace(/\s+$/, '');
    };
    // data-l: número de renglón de letra dentro de la parte, igual en Cantante y en Músico (para acomodarlos al cambiar).
    let nl = 0; const dl = () => ` data-l="${k}.${nl++}"`;
    const line = l => {
      if (l.t === 'blank') return '<div class="gap"></div>';
      if (l.t === 'pair') {
        if (!mus) return `<div${dl()}>${esc(l.segs.map(x => x[1]).join('').trim())}</div>`;
        const g = l.puente || l.modula || l.repite ? gruposAcordes(l.segs.map(x => x[0]), l.puente) : [];
        // Una nota con palabras ("(Para repetir coro: C#/F)") va entera; se transportan solo sus acordes.
        const ac = (X, c) => /\s/.test(c) ? xpose(X, c) : X.chord(c);
        const segs = l.segs.map(([c, t], i) => [!c ? '' : g[i] ? (VER[g[i]] ? ac(TG[g[i]], c) : '') : ac(T, c), t]);
        const it = []; segs.forEach(([c, t]) => t.split(/(\s+)/).forEach((x, j) => { if (j === 0 || x) it.push({ c: j === 0 ? c : '', t: x }); }));
        const words = []; let cur = [];
        it.forEach(o => { if (/^\s+$/.test(o.t) && !o.c) { if (cur.length) words.push(cur); words.push([o]); cur = []; } else cur.push(o); });
        if (cur.length) words.push(cur);
        const sg = o => `<span class="sg"><b>${esc(o.c)}</b><span>${esc(o.t)}</span></span>`;
        return `<div class="pair"${dl()}>${words.map(w => `<span class="w">${w.map(sg).join('')}</span>`).join('')}</div>`;
      }
      if (l.t === 'ch') { const v = textoCh(l); return v.trim() ? `<div class="ch">${esc(v)}</div>` : ''; }
      if (l.t === 'mix') { const v = textoCh(l); return v.trim() ? `<div class="mix${l.at != null ? ' at' : ''}"${l.at != null ? ` data-anchor="${esc(l.at)}"` : ''}>${esc(v)}</div>` : ''; }
      return `<div${l.t === 'ly' ? ' class="ly"' + dl() : ''}>${esc(mus ? l.v : l.v.replace(/\s{2,}/g, ' ').trim())}</div>`;
    };
    // Aclaración del título ("(Primera vez menos acordes)", primer renglón de la parte): va en el renglón del título.
    const iA = ls.findIndex(l => l.t !== 'blank'), acl = iA >= 0 && ls[iA].t === 'ly' && /^\(.*\)$/.test(String(ls[iA].v).trim()) && labOf(e) ? String(ls[iA].v).trim() : '';
    const L = ls.filter((l, i) => !acl || i !== iA).map(line).filter(Boolean);
    const aclH = acl ? `<span class="acl">${esc(acl)}</span>` : '';
    // Indicador en el renglón del título: "Coro  ↑ A (+1½)".
    const ind = p.indicador ? `<span class="modi">${p.indicador.dir} ${esc(showKey(T.key, P.not))} (${enTonos(p.indicador.dif)})</span>` : '';
    // Un título que nombra un tono ("Inter para subir a A") lo transporta igual que los acordes.
    const label = tituloTransportado(labOf(e), p.sh, k => showKey(k, P.not));
    if (!label && !ind && !L.length) return sep;
    // Dinámica de la parte (una sola): al lado del título, con su mismo formato. En Intro, Inter y Final (los acordes van
    // al lado del título) va en el renglón de abajo, también con formato de título (pedido por Lautaro, 08-12-2026).
    const instr = /^(intro|inter|interludio|instrumental|final|outro)\b/i.test(labOf(e) || '');
    const dinT = e.din && label && !instr ? `<span class="dint">▸ ${esc(e.din)}</span>` : '';
    const dinB = e.din && !dinT ? `<div class="sec dinsec">▸ ${esc(e.din)}</div>` : '';
    // Modo edición (✎ junto al nombre de la canción): cada parte con acordes se toca para editarlos.
    // Fuera de ese modo la hoja no muestra nada nuevo.
    const edP = ed && base_ && base_.some(l => l.t !== 'blank');
    const tag = edP && e.lineas ? `<span class="edtag">editada${e.editado && e.editado.quien ? ' · ' + esc(e.editado.quien) : ''}</span>` : '';
    const nc = NO_CORTAR(p.cancion, labOf(e)) ? ' data-nc' : '';
    const sec = edP ? `<section class="parte edp" data-k="${k}"${nc} data-ac="${k}" role="button" tabindex="0" aria-haspopup="dialog" aria-label="Editar letra y acordes de ${esc(label || 'la parte')}${e.lineas ? ' (editada)' : ''}">` : `<section class="parte" data-k="${k}"${nc}>`;
    // Una parte de un solo renglón de acordes (Intro, Inter, Final) los muestra al lado del título; con 2 o más, abajo.
    // Con la flecha de cambio de tono no: los acordes van abajo, para no mezclarse con "↑ E (+½)" (pedido por Lautaro, v117).
    if (label && !ind && ls.length === 1 && L.length === 1 && (ls[0].t === 'ch' || (ls[0].t === 'mix' && ls[0].at == null)))
      return `${sep}${sec}<div class="sec inl"><span>${corch(label)}</span>${ind}<span class="${ls[0].t}">${esc(textoCh(ls[0]))}</span></div>${dinB}${tag}</section>`;
    // Variantes (Músico, en una reunión): el nombre de la parte es un chip para elegir otra ("es el Coro 2"). No en modo edición.
    const nv = vari && !ed && e.src != null && !e.nueva ? variantesDe(s, e.src).length : 0;
    const nomP = nv ? `<button type="button" class="varc" data-var="${k}" aria-haspopup="dialog" aria-label="${esc(label || 'Parte')}: elegir otra variante (hay ${nv})">${label ? corch(label) : 'Parte'} <span class="vart" aria-hidden="true">▾</span></button>` : label ? `<span>${corch(label)}</span>` : '';
    const head = label || ind || nv ? `<div class="sec${acl ? ' cacl' : ind ? ' inl' : ''}">${acl ? `<span class="tit">${nomP}${ind}${dinT}</span>` : nomP + ind + dinT}${aclH}</div>` : '';
    return `${sep}${L.length ? sec : sec.replace('class="parte', 'class="parte solo')}${head}${dinB}${tag}${L.join('')}</section>`;
  })(p, k)).join('') + dlH(item.dinFin);
  return { rows, kd, info, arr: R.arr };
}

/** HTML de la pantalla de una canción (v: { song, mode, shift, ctx, editAc }); atras: la flecha de arriba. */
function hojaHTML(v, atras = back()) {
  const { song: s, mode, shift, ctx } = v, mus = mode === 'm';
  const c = ctx && ctx.item;
  const item = c ? conDelta(c, shift - shiftTo(s, c.tono)) : { id: rid(s), tono: keyAt(s, shift), arr: defArr(s) };
  // Variantes: solo en Músico dentro de una reunión, si el orden difiere del Word o es un medley.
  const vari = !!(mus && c && (c.tipo === 'medley' || ((c.arr || []).length && !mismoOrden(s, c.arr))));
  // Acordes compartidos: en Músico, dentro de una reunión, el ✎ junto al nombre de la canción abre el modo edición
  // (vale solo para esta canción de esta reunión: al pasar a otra, se sale).
  const puedeEd = !!(mus && c && ctx.ses), claveEd = puedeEd ? ctx.ses.id + '#' + ctx.i : '';
  // Editar la canción desde la lista (v143, pedido por Lautaro): en Músico, con una cuenta iniciada y si la canción tiene Word.
  // Los cambios se juntan acá (v.edW: { bloque: líneas }) y al final se guardan en el Word (Dueño, Admin) o se sugieren (Usuario).
  const puedeW = !c && mus && puedeEditarWord(s), claveW = 'w#' + s.id, edW = puedeW && v.editAc === claveW && !!v.edW;
  const ed = (puedeEd && v.editAc === claveEd) || edW;
  if (edW) item.arr = item.arr.map(e => { const b = contenidoDe(s, e.src), L = b && v.edW[b.id]; return L ? { ...e, lineas: L } : e; });
  const { rows, kd, info, arr: arrUsado } = sheetRows(item, mus, vari, ed);
  const nW = edW ? Object.keys(v.edW).length : 0;

  // Grupos (.grp) solo para cómo se ven: −½ · tono · +½ y A− · A+ van juntos. Todo en una fila, también a 360 px (v83).
  const ctl = (mus ? `<span class="grp"><button type="button" id="dn" aria-label="Bajar medio tono">−½</button>
      <span class="now" id="now" title="Tono actual" aria-live="polite">${esc(kd)}</span>
      <button type="button" id="up" aria-label="Subir medio tono">+½</button></span>
      <button type="button" id="orig" title="Volver al tono original"${shift !== shOrig(s) ? '' : ' disabled'}>Orig.</button>
      <button type="button" id="not" title="Cambiar cifrado: C / Do / grados">${['C', 'Do', 'I'][P.not]}</button><span class="sp"></span>` : '<span class="sp"></span>')
    + `<span class="grp"><button type="button" id="sm" aria-label="Achicar letra">A−</button><button type="button" id="bg" aria-label="Agrandar letra">A+</button></span>
       <button type="button" id="sw">${mus ? 'Cantante' : 'Músico'}</button>`;

  const r = ctx && ctx.ses, i = ctx && ctx.i;
  let nav = '';
  if (r && i != null) {
    const Pv = r.canciones[vecino(r, i, -1)], Nx = r.canciones[vecino(r, i, 1)], t = c => esc(tituloItem(c));
    nav = `<nav class="snav" aria-label="Canciones de la reunión">${Pv ? `<button type="button" id="pv"><small>← Anterior</small><b>${t(Pv)}</b></button>` : '<span></span>'}
      ${Nx ? `<button type="button" id="nx" class="nx"><small>Siguiente →</small><b>${t(Nx)}</b></button>`
           : `<button type="button" id="fin" class="nx"><small>Fin de la reunión</small><b>Volver a la lista</b></button>`}</nav>`;
  }
  const fin = '<div class="sheetend"><button type="button" id="pr">Imprimir o guardar PDF</button></div>';
  // Recuadro del tono en una reunión: "Reunión" si está en el tono del director; si se transportó, botón "↺ Volver a X".
  const shReu = c ? shiftTo(s, c.tono) : 0, enReu = !!c && shift === shReu, kReu = c ? showKey(c.tono, P.not) : '';
  // Encabezado: intérprete · tono original (y BPM) en un renglón; "Dirige X" abajo, solo si hay director.
  const meta = [esc(interp(s)), s.medley ? 'Medley' : `${tonoMeta(s)}${s.bpm ? ' · ' + esc(s.bpm) + ' BPM' : ''}`].filter(Boolean).join(' · ') + escuchar(s)
    + (ctx && ctx.quien ? `</p><p class="meta"><b>Dirige ${esc(ctx.quien)}</b>` : '');
  // v136 (Lautaro): al bajar en la canción, la flecha de volver queda flotando arriba (sin subir hasta el tope).
  const flot = atras ? atras.replace('class="back"', 'class="back flot" id="volverf" hidden') : '';
  const html = `${atras}${flot}
  <article class="sheet">
    <header class="songhead"><div><h2 class="title">${esc(s.titulo)}${puedeEd || puedeW ? `<button type="button" class="edm${ed ? ' on' : ''}" id="edm" aria-pressed="${ed}" aria-label="${ed ? 'Salir del modo edición' : 'Editar letra y acordes'}" title="Editar letra y acordes">✎</button>` : ''}</h2><p class="meta">${meta}</p>${s.estado === 'nueva' ? `<p class="meta nueva-m"><span class="nueva">Nueva · sin revisar</span>${mus && s.sinAcordes ? ' Sin acordes todavía.' : ''}</p>` : ''}</div>
      ${!mus ? '' : !c ? stamp(kd, shift !== shOrig(s) ? 'Ahora' : 'Tono') : enReu ? stamp(kd, 'Reunión')
        : `<button type="button" class="stamp volver" id="vreu" aria-label="Tono ${esc(kd)}. Volver al tono de la reunión, ${esc(kReu)}"><span class="stamp-k">${esc(kd)}</span><span class="stamp-l">↺ Volver a ${esc(kReu)}</span></button>`}</header>
    <div class="ctl ctl-c" role="toolbar" aria-label="Controles">${ctl}</div>
    ${edW ? `<div class="edbar edw" role="status"><span><b>Editar la canción</b>${nW ? `${nW === 1 ? 'Cambiaste 1 parte' : `Cambiaste ${nW} partes`}. Podés seguir tocando otras.` : 'Tocá una parte para cambiar letra y acordes.'}</span>
      <span class="edbt"><button type="button" class="neutro" id="edx">Cancelar</button><button type="button" class="primary" id="edok">${!nW ? 'Listo' : esAdmin() ? 'Guardar en el Word' : 'Sugerir cambio'}</button></span></div><div id="edz"></div>`
      : ed ? '<div class="edbar" role="status"><span><b>Modo edición</b>Tocá una parte para cambiar letra y acordes.</span><button type="button" class="primary" id="edok">Listo</button></div>' : ''}
    <div class="lines ${mus ? '' : 'singer'}${ed ? ' editando' : ''}">${rows}</div>
    ${nav ? '' : fin}
  </article>${nav ? nav + fin : ''}`;
  return { html, s, mus, c, item, vari, puedeEd, claveEd, ed, info, arrUsado, r, i, shReu, kd, puedeW, claveW, edW, nW };
}

function drawSheet(anim) {
  const shift = view.shift;
  const selloViejo = anim && !reduced() ? $('.stamp') : null, selloRect = selloViejo?.getBoundingClientRect();
  const { html, s, mus, item, vari, puedeEd, claveEd, ed, info, arrUsado, r, i, shReu, kd, puedeW, claveW, edW, nW } = hojaHTML(view);
  app.innerHTML = html;
  TOPE = mus ? fitSheet() : fitSinger();
  anchorMixes();
  // Transportar: los acordes que se ven cambian con un fundido rápido.
  if (anim && !reduced()) {
    cruzarSello(selloViejo, selloRect, $('.stamp'), anim);
    fundirVisibles($$(ACORDES), [{ opacity: .25 }, { opacity: 1 }]);
  }

  const keep = f => () => { const y = scrollY; f(); scrollTo(0, y); };
  if (mus) {
    $('#dn').onclick = keep(() => { view.shift--; drawSheet(-1); });
    $('#up').onclick = keep(() => { view.shift++; drawSheet(1); });
    $('#orig').onclick = keep(() => { view.shift = shOrig(s); drawSheet(1); });
    if ($('#vreu')) $('#vreu').onclick = keep(() => { view.shift = shReu; drawSheet(1); });
    $('#not').onclick = keep(() => { P.not = (P.not + 1) % 3; savePrefs(); drawSheet(); });
  }
  const tam = d => keep(() => { const t = TOPE; if (!t) return; const v = Math.max(t.lo, Math.min(t.hi, t.ef + d)); if (v === t.ef) return;
    if (mus) P.adj = v; else P.sadj = v; savePrefs(); drawSheet(); });
  $('#sm').onclick = tam(-1);
  $('#bg').onclick = tam(1);
  $('#sw').onclick = () => {
    view.mode = mus ? 'c' : 'm';
    if (r) { P.modos[r.id] = view.mode; savePrefs(); } else replaceHash(`#/cancion/${s.id}/${view.mode}`);
    morphModo(() => drawSheet(), !mus);
  };
  $('#pr').onclick = () => imprimir(hojaImpresa(item, mus), `${s.titulo} [${kd}]`, r ? encabezadoSes(r) : '');
  if (vari) $$('[data-var]').forEach(b => b.onclick = () => hojaVariante(r, i, +b.dataset.var));
  if (puedeEd) {
    const modo = on => { view.editAc = on ? claveEd : null; const y = scrollY; drawSheet(); scrollTo(0, y); if (!on) $('#edm')?.focus({ preventScroll: true }); };
    $('#edm').onclick = () => modo(!ed);
    if (ed) {
      $('#edok').onclick = () => modo(false);
      $$('[data-ac]').forEach(b => {
        const abrir = () => hojaAcordes(r, i, +b.dataset.ac, info[+b.dataset.ac], arrUsado);
        b.onclick = abrir;
        b.onkeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); abrir(); } };
      });
    }
  }
  if (puedeW) {
    const redib = () => { const y = scrollY; drawSheet(); scrollTo(0, y); };
    const salir = () => { view.editAc = null; view.edW = null; redib(); $('#edm')?.focus({ preventScroll: true }); };
    $('#edm').onclick = () => { if (edW) $('#edx').click(); else { view.editAc = claveW; view.edW = {}; redib(); } };
    if (edW) {
      $('#edx').onclick = () => {
        if (!nW) return salir();
        const z = $('#edz'); z.innerHTML = confirmHTML('¿Descartar los cambios que hiciste?', 'Sí, descartar', true); abrirAviso(z);
        z.querySelector('#n').onclick = () => cerrarAviso(z); z.querySelector('#y').onclick = salir;
      };
      $('#edok').onclick = () => nW ? guardarEdicion(s) : salir();
      $$('[data-ac]').forEach(b => {
        const abrir = () => hojaParteW(s, +b.dataset.ac, info[+b.dataset.ac], arrUsado);
        b.onclick = abrir;
        b.onkeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); abrir(); } };
      });
    }
  }
  if (r) {
    $('#pv') && ($('#pv').onclick = () => go(`#/reunion/${r.id}/${vecino(r, i, -1)}`, 'back'));
    $('#nx') && ($('#nx').onclick = () => go(`#/reunion/${r.id}/${vecino(r, i, 1)}`));
    $('#fin') && ($('#fin').onclick = () => go(`#/reunion/${r.id}`, 'back'));
  }
}

/**
 * Hoja para que el músico elija otra variante de una parte (sin clave). El cambio queda en el arreglo de la reunión,
 * con su nombre, y lo ven todos los dispositivos.
 */
function hojaVariante(r, i, k) {
  const c = r.canciones[i], e = c && c.arr[k]; if (!e) return;
  const s = songBy(c.tipo === 'medley' ? e.cancion : c.id); if (!s) return;
  const V = variantesDe(s, e.src); if (!V.length) return;
  // Acordes de cada variante desde el primero en que se diferencian (así se reconoce cuál es).
  const acs = b => [].concat(...b.lines.map(l => l.t === 'pair' ? l.segs.map(y => y[0]).filter(Boolean) : l.t === 'ch' || l.t === 'mix' ? l.v.split(/\s+/).filter(Boolean) : []));
  const AC = V.map(acs); let n0 = 0; while (n0 < AC[0].length && AC.every(a => a[n0] === AC[0][n0])) n0++;
  const primerAcorde = b => { const a = AC[V.indexOf(b)]; return a.length ? (n0 ? '… ' : '') + a.slice(n0, n0 + 6).join(' ') + (a.length > n0 + 6 ? ' …' : '') : ''; };
  const w = document.createElement('div'); w.className = 'tsheetw';
  w.innerHTML = `<div class="veil"></div><div class="tsheet" role="dialog" aria-modal="true" aria-labelledby="vh-t"><div class="bar"></div>
    <h3 id="vh-t">¿Qué ${esc(labOf(e) || 'parte')} es?</h3><p>Misma letra, otros acordes. El cambio queda en la reunión para todos.</p>
    <div class="vars">${V.map(b => `<button type="button" data-vs="${b.id}" aria-pressed="${b.id === e.src}"><b>${esc(b.label || '(inicio)')}</b><small>${esc(primerAcorde(b)) || 'sin acordes'}</small></button>`).join('')}</div>
    <button type="button" class="ok">Cancelar</button></div>`;
  app.append(w);
  const cerrar = () => { cerrarHoja(w); document.removeEventListener('keydown', tecla); const b = $(`[data-var="${k}"]`); if (b) b.focus({ preventScroll: true, focusVisible: false }); };
  const tecla = ev => { if (ev.key === 'Escape') cerrar(); };
  document.addEventListener('keydown', tecla);
  w.querySelector('.veil').onclick = cerrar; w.querySelector('.ok').onclick = cerrar;
  w.querySelectorAll('[data-vs]').forEach(b => b.onclick = async () => {
    const src = +b.dataset.vs; if (src === e.src) return cerrar();
    const nb = blocksOf(s)[src], antes = { src: e.src, label: e.label, variante: e.variante };
    // Se ve enseguida; si el servidor no lo guarda, vuelve como estaba.
    const de = e.variante ? e.variante.de : e.src;
    e.src = src; e.label = nb.label; if (src === de) delete e.variante; else e.variante = { de, fecha: new Date().toISOString() };
    cerrarHoja(w); document.removeEventListener('keydown', tecla); const y = scrollY; drawSheet(); scrollTo(0, y);
    try { const p = await ds.elegirVariante({ id: r.id, i, k, item: c.pid, parte: e.pid, src, label: nb.label });
      if (p) { e.src = p.src; e.label = p.label; if (p.variante) e.variante = p.variante; else delete e.variante; } listo(); }
    catch (x) { Object.assign(e, antes); if (!antes.variante) delete e.variante; const y2 = scrollY; drawSheet(); scrollTo(0, y2); toast(x.message || 'No se pudo guardar.'); }
  });
  (w.querySelector('[aria-pressed="true"]') || w.querySelector('.ok')).focus({ preventScroll: true });
  abrirHoja(w);
}

/**
 * Acordes de una parte del arreglo (Músico, sin clave; SPEC §7 "Arreglo compartido"). Se editan en el tono en que
 * se toca, renglón por renglón, encima de la letra (que no se toca), y se guardan en el tono escrito.
 * También: historial de la parte y "Restaurar acordes" (versión base o como la última vez).
 */
const fechaHora = iso => { const d = new Date(iso); if (isNaN(d)) return '';
  const h = isoOf(d) === isoOf(new Date()) ? 'hoy' : fmt(isoOf(d)).slice(0, 5);
  return `${h} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
/** La misma parte (canción y bloque) en la última reunión anterior donde se tocó: { lineas, fecha } o null. */
function ultimaVezParte(r, c, e) {
  const id = c.tipo === 'medley' ? e.cancion : c.id;
  const prev = SES.filter(x => x !== r && !x.borrada && x.fecha && x.fecha < r.fecha).sort((a, b) => b.fecha.localeCompare(a.fecha));
  for (const x of prev) for (const it of x.canciones || []) {
    if (!(it.tipo === 'medley' ? (it.canciones || []).some(y => y.id === id) : it.id === id)) continue;
    const p = (it.arr || []).find(q => (it.tipo === 'medley' ? q.cancion === id : true) && q.src === e.src && !q.nueva);
    return { lineas: p && p.lineas || null, fecha: x.fecha };
  }
  return null;
}
/** Última vez que se tocó la canción sola (no en medley), en una reunión anterior: { r, it } o null. */
function ultimaVezItem(r, id) {
  const prev = SES.filter(x => x !== r && x.id !== r.id && !x.borrada && x.fecha && x.fecha < r.fecha).sort((a, b) => b.fecha.localeCompare(a.fecha));
  for (const x of prev) { const it = (x.canciones || []).find(c => c.tipo !== 'medley' && c.id === id); if (it) return { r: x, it }; }
  return null;
}
/** Hoja al agregar una canción que ya se tocó: "Como la última vez" o "Versión base". */
function hojaComoUltima(s, ult, base, agregar, tono) {
  const { r: x, it } = ult;
  // Copia del arreglo: partes, orden, xN, tonos, "mostrar", partes nuevas y acordes editados (sin pids ni historial).
  const copia = { id: rid(s), tono: it.tono || base.tono, quien: base.quien, desde: x.id + '#' + (it.pid || ''),
    arr: ((it.arr || []).length ? it.arr : defArr(s)).map(p => {
      const o = { label: p.label, rep: p.rep }; if (p.nueva) o.nueva = true; else o.src = p.src;
      ['tono', 'mostrar', 'lineas'].forEach(kk => { if (p[kk] != null && p[kk] !== false) o[kk] = p[kk]; });
      return o;
    }) };
  if (it.modulante != null) copia.modulante = it.modulante;
  if (tono && copia.tono !== tono) cambiarInicio(copia, tono);   // tono sugerido por la persona que dirige
  let sec = ''; try { sec = tonosDelItem(copia, { [s.id]: s }).secuencias[0].tonos.join('→'); } catch (e) { sec = copia.tono; }
  const w = document.createElement('div'); w.className = 'tsheetw';
  w.innerHTML = `<div class="veil"></div><div class="tsheet" role="dialog" aria-modal="true" aria-labelledby="cu-t"><div class="bar"></div>
    <h3 id="cu-t">${esc(s.titulo)}</h3><p>¿Cómo la agregás?</p>
    <div class="vars"><button type="button" data-cu="u"><b>Como la última vez</b><small>${esc(nombreSes(x))}${it.quien ? ' · dirigió ' + esc(it.quien) : ''} · ${esc(sec)}</small></button>
      <button type="button" data-cu="b"><b>Versión base</b><small>Como está en la carpeta, en ${esc(base.tono)}</small></button></div>
    <button type="button" class="ok">Cancelar</button></div>`;
  app.append(w);
  const cerrar = () => { cerrarHoja(w); document.removeEventListener('keydown', tecla); };
  const tecla = ev => { if (ev.key === 'Escape') cerrar(); };
  document.addEventListener('keydown', tecla);
  w.querySelector('.veil').onclick = cerrar; w.querySelector('.ok').onclick = cerrar;
  w.querySelectorAll('[data-cu]').forEach(b => b.onclick = () => { cerrar(); agregar(b.dataset.cu === 'u' ? copia : base); });
  w.querySelector('[data-cu]').focus({ preventScroll: true });
  abrirHoja(w);
}

function hojaAcordes(r, i, k, inf, arrUsado) {
  const c = r.canciones[i]; if (!c || !inf) return;
  const e0 = (c.arr || []).length ? c.arr[k] : arrUsado[k]; if (!e0) return;
  const TD = transposer({ tono: inf.escr || 'C' }, inf.sh || 0, 0);                    // escrito → tocado (cifrado americano)
  const TB = transposer({ tono: tonoMas(inf.escr || 'C', inf.sh || 0) }, -(inf.sh || 0), 0);  // tocado → escrito
  const ac = X => t => /\s/.test(t) ? xpose(X, t) : X.chord(t);
  const ln = X => (v, mix) => X.line(v, mix);
  const texto0 = lineasATexto(inf.lines, ac(TD), ln(TD));
  const conPuente = inf.lines.some(l => l.puente);
  // La misma parte en todo el arreglo (Coro que vuelve): el cambio va a todas sus apariciones.
  const arrA = (c.arr || []).length ? c.arr : arrUsado;
  const mismas = arrA.map((x, j) => j).filter(j => j === k || (!e0.nueva && !arrA[j].nueva && arrA[j].src === e0.src && (arrA[j].cancion || null) === (e0.cancion || null)));
  const nombre = labOf(e0) || 'la parte', ult = ultimaVezParte(r, c, e0);
  const igualA = L => JSON.stringify(L || null) === JSON.stringify(e0.lineas || null);
  // Versiones anteriores: solo las que quedaron al guardar un cambio (la actual está en el cuadro).
  const prev = (e0.cambios || []).filter(h => !igualA(h.lineas));
  const nomV = h => h.lineas ? 'Editada' : 'Versión base';
  const filas = Math.min(18, Math.max(6, texto0.split('\n').length + 1));
  const w = document.createElement('div'); w.className = 'tsheetw';
  w.innerHTML = `<div class="veil"></div><div class="tsheet acsheet" role="dialog" aria-modal="true" aria-labelledby="ah-t"><div class="bar"></div>
    <h3 id="ah-t">${esc(nombre)}</h3>
    <p>En ${esc(inf.tono || '')}, como en el Word: acordes arriba de la letra. Solo para esta reunión; lo ven todos.${mismas.length > 1 ? ` Cambia las ${mismas.length} veces que aparece.` : ''}${P.not ? ' Acordes en cifrado americano (C, D, E…).' : ''}</p>
    <textarea class="actx" id="ac-t" rows="${filas}" wrap="off" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" aria-label="Letra y acordes de ${esc(nombre)}">${esc(texto0)}</textarea>
    <div id="ac-pv" hidden><h4>Vista previa</h4><div class="acpv"></div><ul class="acav" id="ac-av"></ul></div>
    <p class="err" id="ac-err" hidden></p>
    <div class="acbt"><button type="button" class="neutro" id="ac-x">Cancelar</button><button type="button" class="primary" id="ac-ok">Vista previa</button></div>
    ${(e0.lineas && !e0.nueva) || (ult && !igualA(ult.lineas)) ? `<h4>Restaurar</h4><div class="acr">
      ${e0.lineas && !e0.nueva ? '<button type="button" data-rs="base">Versión base</button>' : ''}
      ${ult && !igualA(ult.lineas) ? `<button type="button" data-rs="ult">Como la última vez (${esc(fmt(ult.fecha).slice(0, 5))})</button>` : ''}</div>` : ''}
    ${prev.length ? `<details class="ach"><summary>Versiones anteriores (${prev.length})</summary><ul>${prev.map((h, n) => `<li><span>${nomV(h)}${h.fecha ? ' · ' + esc(fechaHora(h.fecha)) : ''}</span><button type="button" data-hi="${n}">Restaurar</button></li>`).join('')}</ul></details>` : ''}
    </div>`;
  app.append(w);
  const q = x => w.querySelector(x), err = q('#ac-err'), tx = q('#ac-t'), ok = q('#ac-ok'), pv = q('#ac-pv');
  const fallo = m => { err.textContent = m; err.hidden = false; err.scrollIntoView({ block: 'nearest' }); };
  const cerrar = () => { cerrarHoja(w); document.removeEventListener('keydown', tecla); const b = $(`[data-ac="${k}"]`); if (b) b.focus({ preventScroll: true, focusVisible: false }); };
  const tecla = ev => { if (ev.key === 'Escape') cerrar(); };
  document.addEventListener('keydown', tecla);
  q('.veil').onclick = cerrar; q('#ac-x').onclick = cerrar;

  const guardar = async (lineas, btn) => {
    const sinArr = !(c.arr || []).length;
    // Ítem en el orden original: el arreglo base con pids (igual que el motor) para poder guardar una parte.
    if (sinArr) c.arr = arrUsado.map((x, j) => ({ ...x, pid: c.pid + 'p' + j }));
    w.querySelectorAll('button,textarea').forEach(b => b.disabled = true); if (btn) btn.textContent = 'Guardando…';
    try {
      for (const j of mismas) {
        const e = c.arr[j];
        const p = await ds.editarAcordes({ id: r.id, i, k: j, item: c.pid, parte: e.pid, lineas, base: c.arr });
        if (p.lineas) e.lineas = p.lineas; else delete e.lineas;
        e.cambios = p.cambios; e.editado = p.editado;
      }
      cerrar(); const y = scrollY; drawSheet(); scrollTo(0, y);
      toast(lineas ? 'Cambios guardados.' : 'Volvió a la versión base.'); listo();
    } catch (x) {
      if (sinArr && !mismas.some(j => c.arr[j].editado)) c.arr = [];
      w.querySelectorAll('button,textarea').forEach(b => b.disabled = false); if (btn) btn.textContent = btn.dataset.t || btn.textContent;
      fallo(x.message || 'No se pudo guardar.');
    }
  };
  // Primer toque: vista previa (como se verá en la hoja) y avisos. Segundo: guardar. Si se vuelve a escribir, otra vez vista previa.
  let listo = null;
  tx.oninput = () => { if (listo) { listo = null; pv.hidden = true; ok.textContent = 'Vista previa'; } err.hidden = true; };
  ok.onclick = () => {
    if (listo) return guardar(listo, ok);
    if (tx.value.replace(/\s+$/gm, '').trim() === texto0.replace(/\s+$/gm, '').trim()) { cerrar(); toast('No cambiaste nada.'); return; }
    const { lineas, avisos } = textoALineas(tx.value, ac(TB), ln(TB), conPuente);
    if (!lineas.length) { fallo('La parte quedó vacía.'); return; }
    // Vista previa: la canción entera con el cambio, y se muestra solo esta parte.
    const it = { ...c, arr: arrA.map((x, j) => mismas.includes(j) ? { ...x, lineas } : x) };
    const box = document.createElement('div'); box.innerHTML = sheetRows(it, true).rows;
    const sec = box.querySelector(`section[data-k="${k}"]`);
    q('.acpv').innerHTML = `<div class="lines wrap">${sec ? sec.outerHTML : ''}</div>`;
    q('#ac-av').innerHTML = avisos.map(a => `<li>${esc(a)}</li>`).join('');
    pv.hidden = false; fixChords(q('.acpv .lines')); listo = lineas; ok.dataset.t = ok.textContent = 'Guardar';
    pv.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' });
  };
  w.querySelectorAll('[data-rs]').forEach(b => { b.dataset.t = b.textContent; b.onclick = () => guardar(b.dataset.rs === 'ult' ? ult.lineas : null, b); });
  w.querySelectorAll('[data-hi]').forEach(b => { b.dataset.t = b.textContent; b.onclick = () => guardar(prev[+b.dataset.hi].lineas, b); });
  tx.focus({ preventScroll: true });
  abrirHoja(w);
}

// ---------- Editar la canción desde la lista (v143) ----------
/** Con una cuenta iniciada (cualquier rol) y si la canción viene de un Word de "Letra y Acordes". */
const puedeEditarWord = s => !DEMO && !!ADMIN && !!ADMIN.rol && ADMIN.exp * 1000 > Date.now() + 60000 && !s.medley && /\.docx$/i.test(s.fuente || '');
/** La canción entera con las partes cambiadas (en el tono del Word), para mandar al motor. */
function lineasConCambios(s, C) {
  const B = blocksOf(s), pre = !!B[0] && !B[0].sec, out = [];
  const ini = L => { let c = 0; while (c < L.length && L[c].t === 'blank') c++; return c; };
  const fin = L => { let c = 0; for (let j = L.length - 1; j >= 0 && L[j].t === 'blank'; j--) c++; return c; };
  let k = -1, grupo = [];
  // Las líneas de cada parte, o las cambiadas; los renglones en blanco del principio y del final se conservan.
  const volcar = () => {
    const b = k < 0 ? (pre ? B[0] : null) : B[k + (pre ? 1 : 0)], L = b && C[b.id];
    if (!L) grupo.forEach(l => out.push(l));
    else {
      for (let j = ini(grupo) - ini(L); j > 0; j--) out.push({ t: 'blank' });
      L.forEach(l => out.push(l));
      for (let j = fin(grupo) - fin(L); j > 0; j--) out.push({ t: 'blank' });
    }
    grupo = [];
  };
  s.lineas.forEach(l => { if (l.t === 'sec') { volcar(); k++; out.push({ t: 'sec', v: l.v, ...(l.mod ? { mod: l.mod } : {}) }); } else grupo.push(l); });
  volcar();
  return out;
}
/** Hoja para cambiar letra y acordes de una parte (como en la reunión). El cambio queda pendiente hasta guardar o sugerir. */
function hojaParteW(s, k, inf, arr) {
  const e0 = arr[k], b = e0 && contenidoDe(s, e0.src); if (!b || !inf) return;
  const TD = transposer({ tono: inf.escr || 'C' }, inf.sh || 0, 0);
  const TB = transposer({ tono: tonoMas(inf.escr || 'C', inf.sh || 0) }, -(inf.sh || 0), 0);
  const ac = X => t => /\s/.test(t) ? xpose(X, t) : X.chord(t), ln = X => (v, mix) => X.line(v, mix);
  const texto0 = lineasATexto(inf.lines, ac(TD), ln(TD)), conPuente = b.lines.some(l => l.puente);
  const mismas = arr.map((x, j) => j).filter(j => { const o = contenidoDe(s, arr[j].src); return o && o.id === b.id; });
  const nombre = labOf(e0) || 'la parte', cambiada = !!view.edW[b.id];
  const filas = Math.min(18, Math.max(6, texto0.split('\n').length + 1));
  const w = document.createElement('div'); w.className = 'tsheetw';
  w.innerHTML = `<div class="veil"></div><div class="tsheet acsheet" role="dialog" aria-modal="true" aria-labelledby="ah-t"><div class="bar"></div>
    <h3 id="ah-t">${esc(nombre)}</h3>
    <p>En ${esc(inf.tono || '')}, como en el Word: acordes arriba de la letra.${mismas.length > 1 ? ` Cambia las ${mismas.length} veces que aparece.` : ''}${P.not ? ' Acordes en cifrado americano (C, D, E…).' : ''}</p>
    <textarea class="actx" id="ac-t" rows="${filas}" wrap="off" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" aria-label="Letra y acordes de ${esc(nombre)}">${esc(texto0)}</textarea>
    <div id="ac-pv" hidden><h4>Vista previa</h4><div class="acpv"></div><ul class="acav" id="ac-av"></ul></div>
    <p class="err" id="ac-err" hidden></p>
    <div class="acbt"><button type="button" class="neutro" id="ac-x">Cancelar</button><button type="button" class="primary" id="ac-ok">Vista previa</button></div>
    ${cambiada ? '<h4>Restaurar</h4><div class="acr"><button type="button" id="ac-rs">Como está en el Word</button></div>' : ''}
    </div>`;
  app.append(w);
  const q = x => w.querySelector(x), err = q('#ac-err'), tx = q('#ac-t'), ok = q('#ac-ok'), pv = q('#ac-pv');
  const fallo = m => { err.textContent = m; err.hidden = false; err.scrollIntoView({ block: 'nearest' }); };
  const cerrar = () => { cerrarHoja(w); document.removeEventListener('keydown', tecla); const x = $(`[data-ac="${k}"]`); if (x) x.focus({ preventScroll: true, focusVisible: false }); };
  const tecla = ev => { if (ev.key === 'Escape') cerrar(); };
  document.addEventListener('keydown', tecla);
  q('.veil').onclick = cerrar; q('#ac-x').onclick = cerrar;
  const poner = L => { if (L) view.edW[b.id] = L; else delete view.edW[b.id]; cerrar(); const y = scrollY; drawSheet(); scrollTo(0, y); };
  if (q('#ac-rs')) q('#ac-rs').onclick = () => poner(null);
  let listo = null;
  tx.oninput = () => { if (listo) { listo = null; pv.hidden = true; ok.textContent = 'Vista previa'; } err.hidden = true; };
  ok.onclick = () => {
    if (listo) return poner(listo);
    if (tx.value.replace(/\s+$/gm, '').trim() === texto0.replace(/\s+$/gm, '').trim()) { cerrar(); toast('No cambiaste nada.'); return; }
    const { lineas, avisos } = textoALineas(tx.value, ac(TB), ln(TB), conPuente);
    if (!lineas.some(l => l.t !== 'blank')) { fallo('La parte quedó vacía.'); return; }
    const it = { id: rid(s), tono: keyAt(s, view.shift), arr: arr.map((x, j) => mismas.includes(j) ? { ...x, lineas } : x) };
    const box = document.createElement('div'); box.innerHTML = sheetRows(it, true).rows;
    const sec = box.querySelector(`section[data-k="${k}"]`);
    q('.acpv').innerHTML = `<div class="lines wrap">${sec ? sec.outerHTML : ''}</div>`;
    q('#ac-av').innerHTML = avisos.map(a => `<li>${esc(a)}</li>`).join('');
    pv.hidden = false; fixChords(q('.acpv .lines')); listo = lineas; ok.textContent = 'Aplicar';
    pv.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' });
  };
  tx.focus({ preventScroll: true });
  abrirHoja(w);
}
/** Guardar en el Word (Dueño y Administrador; el Dueño recibe un aviso si fue un Administrador) o sugerir el cambio (Usuario). */
function guardarEdicion(s) {
  const z = $('#edz'), adm = esAdmin(), n = Object.keys(view.edW).length, cw = cambiosAlGuardar(lineasConCambios(s, view.edW));
  z.innerHTML = adm ? confirmHTML(`¿Guardar ${n === 1 ? 'el cambio' : `los ${n} cambios`} en el Word? El Word anterior va a la papelera del Drive (se puede recuperar durante 30 días).${ADMIN.rol === 'admin' ? ' El dueño recibe un aviso.' : ''}${cw.length ? ' Ojo, el Word cambia además en: ' + cw.join(' ') : ''}`, 'Sí, guardar')
    : `<div class="askf confirm" role="alertdialog" aria-label="Sugerir cambio"><p class="cq">Un administrador revisa tu sugerencia antes de cambiar la canción. ¿Querés agregar un comentario? (opcional)</p>
      <textarea id="sgn" rows="2" maxlength="300" placeholder="Por ejemplo: en el coro el acorde es Em"></textarea>
      <div class="cbtn"><button type="button" class="neutro" id="n">Cancelar</button><button type="button" class="primary" id="y">Sugerir cambio</button></div></div>`;
  abrirAviso(z);
  const err = m => { let e = z.querySelector('.err'); if (!e) { e = document.createElement('p'); e.className = 'err'; e.setAttribute('role', 'alert'); z.querySelector('.askf').append(e); } e.textContent = m; };
  z.querySelector('#n').onclick = () => cerrarAviso(z);
  z.querySelector('#y').onclick = async ev => {
    const bt = ev.target, t0 = bt.textContent; bt.disabled = true; bt.textContent = adm ? 'Guardando…' : 'Enviando…';
    try {
      const r = await ds.editarCancion(ADMIN.token, rid(s), lineasConCambios(s, view.edW), adm ? '' : ($('#sgn')?.value || ''));
      view.editAc = null; view.edW = null;
      if (r.guardada && r.cancion) { actualizarCancion(r.cancion); view.song = songBy(s.id) || s; toast('Guardado en el Word.'); }
      else toast('Sugerencia enviada. La revisa un administrador.');
      const y = scrollY; drawSheet(); scrollTo(0, y); listo();
    } catch (x) { bt.disabled = false; bt.textContent = t0; if (x.code === 'admin') setAdmin(null); err(x.message || 'No se pudo guardar.'); }
  };
  (z.querySelector('#sgn') || z.querySelector('#y')).focus({ preventScroll: true });
}

function anchorMixes(raiz = app) {
  raiz.querySelectorAll('.mix[data-anchor]').forEach(m => {
    const p = m.previousElementSibling; if (!p) return;
    const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT); let n;
    while ((n = w.nextNode())) {
      const i = n.textContent.indexOf(m.dataset.anchor.slice(0, 3));
      if (i >= 0) { const rg = document.createRange(); rg.setStart(n, i); rg.setEnd(n, i + 1);
        m.style.paddingLeft = (rg.getBoundingClientRect().left - p.getBoundingClientRect().left) + 'px'; break; }
    }
  });
}

// Separa acordes que chocan (sin empujar la letra salvo que sea necesario).
function fixChords(box) {
  box.querySelectorAll('.pair').forEach(p => {
    let prev = null;
    p.querySelectorAll('.sg>b').forEach(b => {
      if (!b.textContent) return;
      if (prev) {
        const a = prev.getBoundingClientRect(), c = b.getBoundingClientRect();
        const need = a.left + prev.scrollWidth + 6 - c.left;
        if (Math.abs(a.top - c.top) < 4 && need > 0) { const s = b.parentElement; s.style.marginLeft = (parseFloat(s.style.marginLeft || 0) + need) + 'px'; }
      }
      prev = b;
    });
  });
}
// Renglones de solo acordes que no entran en el ancho (SPEC §0, 29-11-2026), en la app y en la impresión: pasan al
// renglón de abajo, cortados después de una "|" que ya está en el Word (la "|" se sigue viendo, al final del de arriba).
// El primer acorde de abajo queda alineado con el primero de arriba. Si el renglón no tiene "|", se corta igual
// después de un guion ("-" o "–") entre acordes (29-11-2026), que también queda al final del de arriba.
// Lautaro revisa a mano estas dos (no se cortan): Alabaré al Señor [Inter 2] y Al que está sentado en el trono (Edgar) [INTRO].
const NO_CORTAR = (id, label) => /^alabare-al-senor-anastasis/.test(id || '') && label === 'Inter 2'
  || id === 'al-que-esta-sentado-en-el-trono-edgar' && /^intro$/i.test(label || '');
function cortarAcordes(L, soloVolver) {
  const lim = L.getBoundingClientRect().left + L.clientWidth - (L.classList.contains('editando') ? 12 : 0);
  L.querySelectorAll('.ch').forEach(el => {
    if (el.dataset.orig != null) { el.textContent = el.dataset.orig; delete el.dataset.orig; el.style.whiteSpace = ''; }
    if (soloVolver || el.closest('[data-nc]')) return;
    const t = el.textContent, sep = t.includes('|') ? /\|/ : /[-–]/; if (!sep.test(t) || !el.firstChild) return;
    el.style.whiteSpace = 'pre';                                  // medir sin que el navegador lo parta solo
    const rg = document.createRange(); rg.selectNodeContents(el); const R = rg.getBoundingClientRect();
    if (R.right <= lim + 1) { el.style.whiteSpace = ''; return; }
    const cols = Math.floor((lim - R.left) / (R.width / t.length)), ind = Math.max(0, t.search(/\S/));
    const corte = (r, i) => sep.test(r[i]) && r.slice(0, i).trim() && r.slice(i + 1).trim();
    const out = []; let rest = t;
    for (let pre = ''; ; pre = ' '.repeat(ind)) {
      if ((pre + rest).trimEnd().length <= cols) { out.push(pre + rest); break; }
      let c = -1;
      for (let i = 0; i < rest.length; i++) if (corte(rest, i) && pre.length + i + 1 <= cols) c = i;
      if (c < 0) for (let i = 0; i < rest.length && c < 0; i++) if (corte(rest, i)) c = i;   // ninguno entra: el primero
      if (c < 0) { out.push(pre + rest); break; }
      out.push((pre + rest.slice(0, c + 1)).trimEnd()); rest = rest.slice(c + 1).trimStart();
    }
    if (out.length < 2) { el.style.whiteSpace = ''; return; }
    el.dataset.orig = t; el.textContent = out.join('\n');
  });
}
// Un token del tema en px (css/app.css, :root), con un valor por si falta.
const tokenPx = (n, d, el = document.documentElement) => parseFloat(getComputedStyle(el).getPropertyValue(n)) || d;
// Topes de A− / A+ (v82): el tamaño final queda entre min y max px. El ajuste guardado se acota a lo que ESTA hoja puede
// mostrar (depende del tamaño que entra a lo ancho, distinto en cada canción), así ningún toque queda "muerto": desde un
// tope, el botón contrario cambia el tamaño al primer toque. En el tope, el botón queda desactivado.
const TAM = { m: { min: 9, max: 40 }, c: { min: 10, max: 44 } };
let TOPE = null;   // { lo, hi, ef } de la hoja abierta (ef: el ajuste que se está viendo)
const topesTam = (modo, fs, adj) => { const t = TAM[modo], lo = Math.ceil(t.min - fs - 1e-6), hi = Math.floor(t.max - fs + 1e-6);
  return { lo, hi, ef: Math.max(lo, Math.min(hi, Math.round(adj))) }; };
function marcarTopes(box, t) {
  const h = box.closest('.sheet'); if (!h) return;
  const sm = h.querySelector('#sm'), bg = h.querySelector('#bg');
  if (sm) sm.disabled = t.ef <= t.lo; if (bg) bg.disabled = t.ef >= t.hi;
}
// Ajuste automático: achica hasta que entre la línea más larga (mín. 11 px); un renglón de solo acordes que aun así
// no entra pasa abajo cortado en una "|"; si sigue sin entrar, la letra se corta entre palabras.
function fitSheet(box = $('.lines')) {
  if (!box) return null; box.classList.remove('wrap'); cortarAcordes(box, true);
  // En modo edición cada parte tiene 10 px de sangría a la izquierda (más 2 de margen).
  const avail = box.clientWidth - (box.classList.contains('editando') ? 12 : 0), clear =() => box.querySelectorAll('.sg').forEach(s => s.style.marginLeft = '');
  // Los renglones de acordes con "|" no cuentan para el tamaño: después se cortan en los "|" (cortarAcordes). Antes
  // contaban enteros y un interludio largo achicaba toda la hoja (v111).
  const cortable = r => { const c = r.classList.contains('ch') ? r : r.querySelector(':scope > .ch'); return !!c && c.textContent.includes('|'); };
  const widest = () => { let w = 0; box.querySelectorAll('.pair,.ch:not(.sec .ch),.mix:not(.sec .mix),.sec.inl').forEach(r => { if (!cortable(r)) w = Math.max(w, r.scrollWidth); }); return w; };
  const set = f => { box.style.setProperty('--fs', f + 'px'); clear(); fixChords(box); };
  let fs = tokenPx('--fs-hoja', 17, box);
  for (let k = 0; k < 12; k++) { set(fs); const w = widest(); if (w <= avail + 1 || fs <= 11) break; fs = Math.max(11, Math.floor(fs * Math.min(.97, avail / w) * 10) / 10); }
  const t = topesTam('m', fs, P.adj);
  set(Math.round((fs + t.ef) * 10) / 10);
  cortarAcordes(box);
  if (widest() > avail + 1) { box.classList.add('wrap'); clear(); fixChords(box); }
  marcarTopes(box, t); return t;
}
function fitSinger(box = $('.lines.singer')) {
  if (!box) return null; box.classList.add('measure');
  const avail = box.clientWidth, widest = () => { let w = 0; box.querySelectorAll('div').forEach(r => { w = Math.max(w, r.scrollWidth); }); return w; };
  let fs = tokenPx('--fs-cantante', 26, box);
  for (let k = 0; k < 14; k++) { box.style.setProperty('--fs', fs + 'px'); const w = widest(); if (w <= avail + 1 || fs <= 12) break; fs = Math.max(12, Math.floor(fs * Math.min(.97, avail / w) * 10) / 10); }
  const t = topesTam('c', fs, P.sadj);
  box.style.setProperty('--fs', Math.round((fs + t.ef) * 10) / 10 + 'px'); box.classList.remove('measure');
  marcarTopes(box, t); return t;
}
let rz; const reajustar = () => { clearTimeout(rz); rz = setTimeout(() => { if (view.song && $('.lines')) { TOPE = view.mode === 'm' ? fitSheet() : fitSinger(); anchorMixes(); } VISTA_AJUSTE?.(); }, 150); };
addEventListener('resize', reajustar);
// Si una fuente termina de llegar después de medir (primera vez, o al cambiar de tema), se vuelve a medir la hoja.
document.fonts?.addEventListener?.('loadingdone', reajustar);

// ---------- Reuniones ----------
const filaSes = r => `<li><button type="button" class="row cal" data-r="${esc(r.id)}">${dateBlock(r.fecha)}<span class="row-main"><b>${esc(nombreSes(r))}</b>
    <small>Dirige ${esc(r.director)} · ${sinNotas(r.canciones).length} ${sinNotas(r.canciones).length === 1 ? 'canción' : 'canciones'}</small></span>${ICON.chev}</button></li>`;
function sesList() {
  setTabs('r');
  const today = isoOf(new Date());
  const up = SES.filter(r => r.fecha >= today).sort((a, b) => (a.fecha || '').localeCompare(b.fecha || '')), nPast = SES.filter(r => !(r.fecha >= today)).length;
  app.innerHTML = `<h2 class="title">Reuniones</h2><button type="button" class="primary wide" id="nw">+ Nueva reunión</button>
  ${up.length ? `<h3 class="group">Próximas</h3><ul class="list">${up.map(filaSes).join('')}</ul>` : '<p class="empty">No hay reuniones próximas. Armá la próxima con “Nueva reunión”.</p>'}
  ${DEMO ? '<p class="note">Modo demo: las reuniones quedan guardadas en este teléfono. La clave de las reuniones de ejemplo es 1234.</p>' : ''}
  ${nPast ? `<a class="fab" id="fab-hist" href="#/historial" aria-label="Historial" title="Historial">${ICON.hist}</a>` : ''}`;
  app.classList.toggle('con-fab', !!nPast);
  $('#nw').onclick = () => go('#/reuniones/nueva');
  $$('[data-r]').forEach(b => b.onclick = () => { desdeInicio(''); go('#/reunion/' + b.dataset.r); });
}
function historial() {
  setTabs(null);
  const today = isoOf(new Date());
  const past = SES.filter(r => !(r.fecha >= today)).sort((a, b) => (b.fecha || '').localeCompare(a.fecha || ''));
  app.innerHTML = `${back()}<h2 class="title">Historial</h2>
  ${past.length ? `<ul class="list">${past.map(filaSes).join('')}</ul>` : '<p class="empty">Todavía no hay reuniones pasadas.</p>'}`;
  $$('[data-r]').forEach(b => b.onclick = () => { desdeInicio(''); go('#/reunion/' + b.dataset.r); });
}

function newSes() {
  setTabs(null);
  app.innerHTML = `${back()}<h2 class="title">Nueva reunión</h2>
  <form id="f" class="form" novalidate>
    <label>Fecha<input name="d" id="fd" type="date" required></label>
    <label>Nombre<input name="n" id="fn" required autocomplete="off"></label>
    <label>Dirige${personSelect('name="p" id="fp"', '')}</label>
    <label>Clave del director<input name="k" id="fk" type="password" required inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="new-password" placeholder="4 números"></label>
    <p class="hint">Se pide para editar o borrar la reunión y no se puede recuperar.</p>
    <p class="err" id="er" role="alert"></p>
    <button class="primary">Crear reunión</button></form>`;
  const fd = $('#fd'), fn = $('#fn'), fk = $('#fk'), f = $('#f'); let touched = false;
  const auto = () => { if (touched || !fd.value) return; const [y, m, d] = fd.value.split('-').map(Number);
    fn.value = DIAS[new Date(y, m - 1, d).getDay()] + ' ' + String(d).padStart(2, '0') + '-' + String(m).padStart(2, '0') + '-' + y; };
  const t = new Date(); t.setDate(t.getDate() + ((7 - t.getDay()) % 7)); fd.value = isoOf(t); auto();
  wirePerson($('#fp'), () => {}); fd.oninput = auto;
  fn.oninput = () => { touched = fn.value.trim() !== ''; };
  fk.oninput = () => { fk.value = fk.value.replace(/\D/g, '').slice(0, 4); };
  // Un solo envío a la vez (v90): tocar "Crear reunión" otra vez mientras se guarda no crea otra reunión.
  let creando = false;
  f.onsubmit = async e => {
    e.preventDefault(); if (creando) return; const er = $('#er');
    if (!fd.value) return er.textContent = 'Elegí una fecha.';
    if (!fn.value.trim()) return er.textContent = 'Escribí un nombre para la reunión.';
    if (!/^\d{4}$/.test(fk.value)) return er.textContent = 'La clave tiene que ser de 4 números.';
    const btn = f.querySelector('.primary'); creando = true; btn.disabled = true; btn.textContent = 'Creando…'; er.textContent = '';
    try {
      const r = await ds.createReunion({ nombre: fn.value.trim(), fecha: fd.value, director: $('[name=p]').value, clave: fk.value });
      SES.unshift(r); unlocked[r.id] = fk.value; P.modos[r.id] = P.modos[r.id] || 'm'; savePrefs();
      replaceHash('#/reunion/' + r.id); go('#/reunion/' + r.id + '/editar'); listo();
    } catch (x) { er.textContent = x.message; creando = false; btn.disabled = false; btn.textContent = 'Crear reunión'; }
  };
}

/** HTML de la pantalla de una reunión ya con modo elegido (modo: 'm' | 'c'); atras: la flecha de arriba. */
function sesHTML(r, modo, atras = back()) {
  let nv = 0; const rows = r.canciones.map((c, i) => { if (esNota(c)) return P.verNotas === false ? '' : notaPlegada(c.nota);
    if (!itemOk(c)) return ''; nv++;
    const sc = songBy(c.id), arr = c.arr || [];
    const extra = c.tipo === 'medley' ? ' · medley' : !arr.length || isDefArr(sc, arr) ? ''
      : !mismoOrden(sc, arr) ? ' · orden modificado' : arr.some(e => e.tono) ? ' · tonos por parte' : ' · arreglo modificado';
    return `<li><button type="button" class="row" data-o="${i}"><span class="num">${nv}</span><span class="row-main"><b>${esc(tituloItem(c))}</b>
      <small>Dirige ${esc(c.quien)}${extra}</small></span><span class="key">${esc(c.tono)}</span></button></li>`; }).join('');
  const hayN = r.canciones.some(esNota), ver = P.verNotas !== false;
  const ojo = hayN ? `<button type="button" id="ojo" class="ojo" aria-pressed="${!ver}" aria-label="${ver ? 'Ocultar' : 'Mostrar'} las notas de la reunión" title="${ver ? 'Ocultar' : 'Mostrar'} notas">${ver ? OJO : OJO_NO}</button>` : '';
  return `${atras}<div class="edtit"><h2 class="title">${esc(nombreSes(r))}</h2>${ojo}</div><p class="meta">Dirige ${esc(r.director)}</p>${avisoFaltan(r)}
  <div class="ctl"><button type="button" id="sm2" class="modebtn" title="Cambiar modo">${modo === 'm' ? ICON.piano : ICON.mic}Modo: ${modo === 'm' ? 'Músico' : 'Cantante'} ⇄</button><span class="sp"></span>
    <button type="button" id="pr" title="Imprimir o guardar como PDF"${sinNotas(r.canciones).length ? '' : ' disabled'}>Imprimir</button><button type="button" id="ed">Editar</button><button type="button" id="del">Borrar</button></div>
  <div id="ask" class="askwrap"></div>
  <ol class="list setlist">${rows || '<li class="empty">Sin canciones todavía. Tocá “Editar” para agregarlas.</li>'}</ol>
  ${r.registrada ? '<p class="hint reg">✓ Anotada en el historial de la planilla.</p>' : ''}`;
}
function openSes(r) {
  setTabs(null);
  const head = `${back()}<h2 class="title">${esc(nombreSes(r))}</h2><p class="meta">Dirige ${esc(r.director)}</p>`;
  if (!P.modos[r.id]) {
    app.innerHTML = `${head}<p class="ask">¿Cómo vas a estar en esta reunión?</p>${modeChooser()}
      <p class="hint">Se aplica a todas las canciones de la reunión. Lo podés cambiar después.</p>`;
    $$('[data-mode]').forEach(b => b.onclick = () => { P.modos[r.id] = b.dataset.mode; savePrefs(); transition(() => openSes(r)); });
    return;
  }
  app.innerHTML = sesHTML(r, P.modos[r.id]);
  $$('[data-o]').forEach(b => b.onclick = () => go(`#/reunion/${r.id}/${b.dataset.o}`));
  $('#pr').onclick = () => {
    const mus = P.modos[r.id] === 'm';
    // Las notas de la reunión van arriba de la canción que sigue (o al final de la última), solo con el ojito abierto.
    let pre = '', hojas = '';
    for (const c of r.canciones) {
      if (esNota(c)) { if (P.verNotas !== false) pre += `<p class="pnota">📝 ${esc(c.nota)}</p>`; continue; }
      if (!itemOk(c)) continue; hojas += hojaImpresa(c, mus, pre); pre = '';
    }
    if (pre) hojas = hojas.replace(/<\/div><\/article>$/, '</div>' + pre + '</article>');
    imprimir(hojas, encabezadoSes(r), encabezadoSes(r));
  };
  $('#ojo') && ($('#ojo').onclick = () => { P.verNotas = P.verNotas === false; savePrefs(); const y = scrollY; openSes(r); scrollTo(0, y); $('#ojo')?.focus(); });
  $('#sm2').onclick = () => { P.modos[r.id] = P.modos[r.id] === 'm' ? 'c' : 'm'; savePrefs(); const y = scrollY; openSes(r); scrollTo(0, y); fundir($('.setlist'), 'k-in'); };
  // soloDuenio: borrar sin clave es solo del Dueño (SPEC §13.1); un Administrador escribe la clave como cualquiera.
  const ask = (what, run, soloDuenio) => {
    if (!navigator.onLine) { $('#ask').innerHTML = '<p class="err">Para editar o borrar hace falta conexión.</p>'; return; }
    const sinClave = esAdmin() && (!soloDuenio || ADMIN.rol === 'duenio');
    const u = unlocked[r.id];
    if (u && (typeof u !== 'object' || sinClave)) return run(u);
    // Admin con sesión de Google: edita cualquier reunión sin la clave (queda en el historial de la reunión).
    if (sinClave) { unlocked[r.id] = { idToken: ADMIN.token }; return run(unlocked[r.id]); }
    const a = $('#ask');
    a.innerHTML = `<form class="askf" id="af"><input id="kk" type="password" inputmode="numeric" maxlength="4" placeholder="Clave" aria-label="Clave del director" autocomplete="off">
      <button class="primary">${what}</button><button type="button" id="cx">Cancelar</button><span id="er" class="err" role="alert"></span></form>`;
    abrirAviso(a);
    const kk = $('#kk'); kk.focus(); kk.oninput = () => { kk.value = kk.value.replace(/\D/g, '').slice(0, 4); };
    $('#cx').onclick = () => cerrarAviso(a);
    $('#af').onsubmit = async e => { e.preventDefault();
      try { await ds.checkClave(r.id, kk.value); if (!unlocked[r.id] || typeof unlocked[r.id] !== 'object') unlocked[r.id] = kk.value; run(kk.value); }
      catch (x) { $('#er').textContent = x instanceof ClaveError ? x.message : 'No se pudo verificar la clave.'; kk.select(); } };
  };
  $('#ed').onclick = () => ask('Editar', () => go(`#/reunion/${r.id}/editar`));
  $('#del').onclick = () => ask('Borrar', clave => {
    const a = $('#ask');
    a.innerHTML = confirmHTML(`¿Borrar “${esc(nombreSes(r))}”?`, 'Sí, borrar', true);
    abrirAviso(a);
    $('#y').onclick = async () => { try { await ds.deleteReunion(r.id, clave); SES = SES.filter(x => x !== r); go('#/reuniones', 'back'); } catch (x) { a.innerHTML = `<p class="err">${esc(x.message)}</p>`; } };
    $('#n').onclick = () => cerrarAviso(a);
  }, true);
}
// ---------- Imprimir / PDF ----------
// Arma una copia limpia (sin botones) en #print y abre el diálogo del sistema; en el celular ofrece "Guardar como PDF".
// Hoja como los documentos de la iglesia: "Nombre [Tono]" centrado, en una línea; sin otros datos.
// Encabezado de cada hoja al imprimir una reunión: su nombre; si no trae la fecha, " - dd-mm-aaaa".
const encabezadoSes = r => { const n = nombreSes(r); return /\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/.test(n) ? n : `${n} - ${fmt(r.fecha)}`; };
function hojaImpresa(item, mus, pre = '') {
  const { rows, kd } = sheetRows(item, mus);
  return `<article class="phoja">${pre}<h2>${esc(tituloItem(item))} [${esc(kd)}]</h2><div class="lines ${mus ? '' : 'singer'}">${rows}</div></article>`;
}
// Alto de la hoja: A4 o carta (se usa el menor de los dos para que entre en ambos). El margen de 9 mm lo pone
// el padding de .phoja, que ya está incluido en scrollHeight.
const HOJA_MM = 279.4;
// IMPRESIÓN MÁS GRANDE (a prueba, SPEC §0 29-11-2026): cada canción que entra cómoda en una hoja se agranda hasta
// ocupar la hoja entera (también cada canción de una reunión, por separado). Las que ya ocupan la hoja o se pasan
// quedan como estaban. Para volver atrás: false.
const IMPRESION_GRANDE = true;
const PT_MAX = 20;
/** Achica la letra de cada canción (hasta 7,5 pt) para que entre en una hoja; si aun así no entra, sigue en la siguiente. */
function ajustarHojas(box) {
  const mm = 96 / 25.4, alto = HOJA_MM * mm;
  box.querySelectorAll('.phoja').forEach(h => {
    const L = h.querySelector('.lines'), base = L.classList.contains('singer') ? 12 : 11;
    const poner = pt => { L.style.fontSize = pt + 'pt'; L.querySelectorAll('.sg').forEach(x => { x.style.marginLeft = ''; });
      fixChords(L); cortarAcordes(L); };
    let pt = base;
    for (; pt >= 7.5; pt -= .5) { poner(pt); if (h.scrollHeight <= alto) break; }
    // Agrandar: de a medio punto mientras siga entrando en la hoja sin partir renglones que antes entraban.
    if (IMPRESION_GRANDE && pt === base && h.scrollHeight <= alto) {
      const d0 = desbordes(L);
      while (pt + .5 <= PT_MAX) { poner(pt + .5); if (h.scrollHeight > alto || desbordes(L) > d0) { poner(pt); break; } pt += .5; }
    }
    // Un renglón de aire entre el título y la primera parte, solo si con él sigue entrando en una hoja (misma letra).
    const extra = parseFloat(getComputedStyle(L).fontSize) * 1.15;
    if (h.scrollHeight + extra <= alto) h.querySelector('h2').style.marginBottom = `calc(4mm + ${extra}px)`;
  });
}
/** Renglones que no entran en el ancho sin partirse (en la copia impresa se parten solos): para no agrandar de más. */
function desbordes(L) {
  L.classList.add('medir'); const w = L.clientWidth; let n = 0;
  L.querySelectorAll('.pair, .ch, .mix, .sec, :scope > .parte > div:not([class])').forEach(r => { if (r.scrollWidth > w + 1) n++; });
  L.classList.remove('medir'); return n + L.querySelectorAll('.ch[data-orig]').length;   // un renglón de acordes cortado cuenta
}
// La copia limpia queda armada (oculta en pantalla, visible solo al imprimir: body.pcopia) hasta cambiar de pantalla.
// No se borra en 'afterprint': Safari de iPad/iPhone y Firefox lo disparan apenas se abre el diálogo, antes de armar
// las hojas, y entonces salía la pantalla (el listado de la reunión) en vez de las canciones.
let tituloPrevio = null, recargaPendiente = false;
function limpiarImpresion() {
  const box = document.getElementById('print'); if (box) box.innerHTML = '';
  document.body.classList.remove('imprimiendo', 'pcopia');
  if (tituloPrevio !== null) { document.title = tituloPrevio; tituloPrevio = null; }
}
function imprimir(html, titulo, arriba) {
  limpiarImpresion();
  let box = document.getElementById('print');
  if (!box) { box = document.createElement('div'); box.id = 'print'; document.body.appendChild(box); }
  // Nombre de la reunión: fijo en el margen superior, se repite en cada hoja impresa y no ocupa lugar de la canción.
  box.innerHTML = (arriba ? `<p class="pses">${esc(arriba)}</p>` : '') + html;
  // Nombre sugerido del PDF. Se deja hasta cambiar de pantalla (limpiarImpresion): no se vuelve atrás en 'afterprint',
  // que Safari y Firefox disparan antes de armar el PDF (por eso se guardaba como "Cancionero").
  tituloPrevio = document.title; document.title = titulo || tituloPrevio;
  // Se mide en pantalla con el ancho de la hoja ('imprimiendo') y después la copia queda lista para el diálogo ('pcopia').
  document.body.classList.add('imprimiendo');
  fuentesHoja().then(() => {
    ajustarHojas(box);
    document.body.classList.replace('imprimiendo', 'pcopia');
    setTimeout(() => print(), 50);
  });
}
// Las fuentes de la hoja tienen que estar cargadas antes de medir: con un tema de prueba que no usa Inter en pantalla
// todavía no bajaron, y los acordes se separaban midiendo con otra letra. Si tardan (sin conexión), a los 1,5 s sigue igual.
const FUENTES_HOJA = ['400 11pt Inter', '600 11pt Inter', '700 11pt Inter', '600 15pt Fraunces', '500 11pt "JetBrains Mono"', '700 11pt "JetBrains Mono"'];
function fuentesHoja() {
  const f = document.fonts;
  if (!f || FUENTES_HOJA.every(x => f.check(x))) return Promise.resolve();
  return Promise.race([Promise.all(FUENTES_HOJA.map(x => f.load(x))), new Promise(r => setTimeout(r, 1500))]).catch(() => {});
}

const openAnim = el => { if (!reduced()) el.animate([{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: EASE }); };

function openSesSong(r, i) {
  const c = r.canciones[i];
  if (!c || !itemOk(c)) return openSes(r);
  const s = c.tipo === 'medley' ? { titulo: tituloItem(c), tono: c.tono, interprete: '', medley: true } : songBy(c.id);
  if (!P.modos[r.id]) { P.modos[r.id] = 'm'; savePrefs(); }
  openSheet(s, P.modos[r.id], { ses: r, i, item: c, quien: c.quien, shift: shiftTo(s, c.tono) });
}

// ---------- Editar reunión ----------
// Guardado en segundo plano y en orden: la pantalla se actualiza al instante y el motor (1–3 s por
// escritura) recibe los cambios en fila. La respuesta solo se aplica si no quedó otro guardado pendiente,
// así no pisa cambios más nuevos hechos mientras tanto.
let colaGuardar = Promise.resolve(), pendientes = 0;
// Se conservan los objetos locales (la pantalla los sigue usando) y solo se copian los pid que asignó el motor.
function tomarIds(r, saved) {
  const { canciones, ...resto } = saved || {}; Object.assign(r, resto);
  (canciones || []).forEach((x, k) => {
    const c = r.canciones[k]; if (!c || c.id !== x.id) return;
    if (!c.pid) c.pid = x.pid;
    (x.arr || []).forEach((p, j) => { if (c.arr && c.arr[j] && !c.arr[j].pid) c.arr[j].pid = p.pid; });
  });
}
function persist(r) {
  pendientes++;
  colaGuardar = colaGuardar.then(async () => {
    try { const saved = await ds.updateReunion(r.id, { canciones: r.canciones }, unlocked[r.id]); if (pendientes === 1) { tomarIds(r, saved); listo(); } }
    catch (x) { toast(x.message || 'No se pudo guardar.'); }
    finally { pendientes--; }
  });
  return colaGuardar;
}
let toastT; function toast(msg) { const t = document.getElementById('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 3500); }
/** Aviso con "Deshacer" (sin diálogo de confirmación): unos segundos para volver atrás. */
function avisoDeshacer(msg, deshacer) {
  const t = document.getElementById('toast'); t.innerHTML = `<span>${esc(msg)}</span> · <button type="button">Deshacer</button>`; t.hidden = false;
  t.querySelector('button').onclick = () => { clearTimeout(toastT); t.hidden = true; deshacer(); };
  clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 5000);
}

/**
 * Hoja de la ruedita de Editar reunión: fecha, nombre y director (con la misma clave), conservando canciones,
 * tonos y arreglos. El id no cambia: links, historial y Registro siguen igual. Si hay sesión de admin, abajo y
 * en chico: clave nueva y el historial de lo que hizo el admin.
 */
function hojaDatos(r) {
  const adm = esAdmin();
  const w = document.createElement('div'); w.className = 'tsheetw';
  w.innerHTML = `<div class="veil"></div><div class="tsheet" role="dialog" aria-modal="true" aria-labelledby="dh-t"><div class="bar"></div>
    <h3 id="dh-t">Datos de la reunión</h3>
    <form id="dr" class="form" novalidate>
      <label>Fecha<input id="drd" type="date" value="${esc(r.fecha)}" required${r.registrada ? ' disabled' : ''}></label>
      ${r.registrada ? '<p class="hint">Ya está anotada en el Registro: la fecha no se puede cambiar.</p>' : ''}
      <label>Nombre<input id="drn" value="${esc(r.nombre)}" autocomplete="off" required></label>
      <label>Dirige${personSelect('id="drp"', r.director)}</label>
      ${adm ? `<label class="adk">Clave nueva<input id="adk" type="password" inputmode="numeric" maxlength="4" autocomplete="new-password" placeholder="Solo si cambia (4 números)"></label>` : ''}
      <p class="err" id="dre" role="alert"></p>
      <div class="edr"><button class="primary">Guardar</button><button type="button" id="drc">Cancelar</button></div></form>
    ${adm ? '<details class="adh"><summary>Historial del admin</summary><ul id="adh"><li>Cargando…</li></ul></details>' : ''}</div>`;
  app.append(w);
  const cerrar = () => { cerrarHoja(w); document.removeEventListener('keydown', tecla); const b = $('#cfg'); if (b) b.focus({ preventScroll: true, focusVisible: false }); };
  const tecla = ev => { if (ev.key === 'Escape') cerrar(); };
  document.addEventListener('keydown', tecla);
  w.querySelector('.veil').onclick = cerrar; w.querySelector('#drc').onclick = cerrar;
  const q = x => w.querySelector(x), drd = q('#drd'), drn = q('#drn'); wirePerson(q('#drp'), () => {});
  const auto = f => { const [y, m, d] = f.split('-').map(Number); return DIAS[new Date(y, m - 1, d).getDay()] + ' ' + String(d).padStart(2, '0') + '-' + String(m).padStart(2, '0') + '-' + y; };
  // Si el nombre era el automático de la fecha, sigue a la fecha nueva.
  let sigue = !!r.fecha && drn.value.trim() === auto(r.fecha);
  drn.oninput = () => { sigue = false; };
  drd.oninput = () => { if (drd.value && sigue) drn.value = auto(drd.value); };
  const adk = q('#adk'); if (adk) adk.oninput = () => { adk.value = adk.value.replace(/\D/g, '').slice(0, 4); };
  if (adm) ds.adminReunion(r.id, ADMIN.token).then(x => { const h = x.historial || [];
    q('#adh').innerHTML = h.length ? h.map(x => `<li>${esc(new Date(x.fecha).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }))} · ${esc(x.quien)}: ${esc(x.que)}</li>`).join('') : '<li>Sin cambios del admin.</li>'; })
    .catch(x => { q('#adh').innerHTML = `<li>${esc(x.message)}</li>`; });
  q('#dr').onsubmit = async ev => {
    ev.preventDefault(); const er = q('#dre'); er.textContent = '';
    if (!drd.value) return er.textContent = 'Elegí una fecha.';
    if (!drn.value.trim()) return er.textContent = 'Escribí un nombre para la reunión.';
    const dir = q('#drp') ? q('#drp').value : r.director, k = adk ? adk.value : '';
    if (k && !/^\d{4}$/.test(k)) return er.textContent = 'La clave tiene que ser de 4 números.';
    try {
      await colaGuardar;   // primero lo que se esté guardando de las canciones
      // Admin: el director nuevo (y la clave nueva) van por adminReunion, así queda como "reasignó".
      if (adm && (k || dir !== r.director)) { const x = await ds.adminReunion(r.id, ADMIN.token, { clave: k || undefined, director: dir !== r.director ? dir : undefined }); r.director = x.reunion.director; }
      const saved = await ds.updateReunion(r.id, { nombre: drn.value.trim(), fecha: drd.value, director: dir }, unlocked[r.id]);
      r.nombre = saved.nombre; r.fecha = saved.fecha; r.director = saved.director;
      cerrar(); toast(k ? 'Datos y clave guardados.' : 'Datos de la reunión guardados.'); listo(); const y = scrollY; editSes(r); scrollTo(0, y);
    } catch (x) { er.textContent = x.message || 'No se pudo guardar.'; }
  };
  drn.focus({ preventScroll: true });
  abrirHoja(w);
}

/** Admin con sesión de Google vigente (no en el modo demo). */
// Dueño o Administrador (SPEC §13.1). El rol lo dice el motor (miRol) al ingresar; un Usuario con cuenta no es admin.
const esAdmin = () => !DEMO && !!ADMIN && ADMIN.exp * 1000 > Date.now() + 60000 && (ADMIN.rol === 'duenio' || ADMIN.rol === 'admin');
function editSes(r) {
  setTabs(null);
  // En un medley, la sugerencia es la de su primera canción (la del tono de inicio).
  const sugItem = c => txtPersona(tonoPersona(r, c.tipo === 'medley' ? ((c.canciones || [])[0] || {}).id : c.id, c.quien || r.director));
  // Medley: un renglón por canción ("Digno de adorar  Medley" / "+ Hermoso nombre"); los nombres largos se cortan con "…".
  const nombreFila = c => {
    if (c.tipo !== 'medley') return `<span class="edt">${esc(tituloItem(c))}</span>`;
    const N = (c.canciones || []).map(x => (songBy(x.id) || {}).titulo).filter(Boolean);
    return `<span class="edt med">${N.map((n, k) => `<span class="nm">${k ? '+ ' : ''}${esc(n)}</span>`).join('')}<small class="medtag">Medley</small></span>`;
  };
  const herr = i => `<span class="tools"><button type="button" data-up="${i}" aria-label="Subir"${i ? '' : ' disabled'}>▲</button><button type="button" data-dn="${i}" aria-label="Bajar"${i < r.canciones.length - 1 ? '' : ' disabled'}>▼</button><button type="button" data-rm="${i}" aria-label="Quitar">✕</button></span>`;
  let nv = 0; const rows = r.canciones.map((c, i) => {
    if (esNota(c)) return `<li class="ed ednota"><div class="edh"><button type="button" class="edn" data-ni="${i}" aria-label="Editar nota: ${esc(tituloNota(c.nota))}"><span class="num">📝</span><span class="edt">${esc(tituloNota(c.nota))}</span></button>${herr(i)}</div></li>`;
    if (!itemOk(c)) return ''; nv++;
    // Tocar el nombre abre el editor de partes (el renglón de tono y Dirige no abre nada).
    return `<li class="ed"><div class="edh"><button type="button" class="edn" data-pa="${i}" aria-label="${esc(tituloItem(c))}: ordenar partes"><span class="num">${nv}</span>${nombreFila(c)}${ICON.chev}</button><span class="tools">
      <button type="button" data-up="${i}" aria-label="Subir"${i ? '' : ' disabled'}>▲</button><button type="button" data-dn="${i}" aria-label="Bajar"${i < r.canciones.length - 1 ? '' : ' disabled'}>▼</button><button type="button" data-rm="${i}" aria-label="Quitar">✕</button></span></div>
      <div class="edr una"><label>Tono<select data-k="${i}">${KEYS.map(k => `<option${k === c.tono ? ' selected' : ''}>${k}</option>`).join('')}</select></label>
      <label>Dirige${personSelect(`data-q="${i}"`, c.quien)}</label></div><p class="sugp" data-sp="${i}">${sugItem(c)}</p></li>`; }).join('');
  app.innerHTML = `${back()}<div class="edtit"><h2 class="title">Editar reunión</h2><button type="button" class="cfg" id="cfg" aria-haspopup="dialog" aria-label="Fecha, nombre y director" title="Fecha, nombre y director"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg></button></div><p class="meta">${esc(nombreSes(r))} · Dirige ${esc(r.director)}</p>${avisoFaltan(r)}
  <ol class="list">${rows || '<li class="empty">Agregá la primera canción con el buscador.</li>'}</ol>
  <div class="form"><label>Agregar canción<input id="ad" type="search" autocomplete="off" placeholder="Buscar por nombre, frase o director"></label>
    <ul class="list sugg" id="sg"></ul>
    <div class="edr"><button type="button" id="mb" aria-expanded="false">Crear medley</button><button type="button" id="nn">+ Nota</button></div>
    <div class="medbox" id="mbx" hidden>
      <p class="hint">Elegí dos o más canciones. El orden se cambia arrastrando ≡, también después en el editor de partes.</p>
      <ol class="medsel" id="mbl"></ol>
      <label>Agregar canción al medley<input id="mbq" type="search" autocomplete="off" placeholder="Buscar por nombre o frase"></label>
      <ul class="list sugg" id="mbs"></ul>
      <div class="edr"><label>Tono de inicio<select id="mbt"></select></label>
        <button type="button" class="primary" id="mbok" disabled>Crear y ordenar partes</button><button type="button" id="mbc">Cancelar</button></div>
    </div>
    <button type="button" class="primary" id="ok">Listo</button></div>`;
  // Al redibujar, cada fila se desliza desde donde estaba (ver moverFilas). filas = las canciones tal como se dibujaron.
  const filas = r.canciones.slice(), idx = li => { const b = li.querySelector('[data-pa],[data-ni]'); return b ? +(b.dataset.pa ?? b.dataset.ni) : -1; };
  const re = () => {
    const A = medirFilas($('ol.list'), li => filas[idx(li)]), fr = $('.form')?.getBoundingClientRect();
    persist(r); const y = scrollY; editSes(r); scrollTo(0, y);
    moverFilas(A, $('ol.list'), li => r.canciones[idx(li)], [[$('.form'), fr]]);
  };
  const swap = (a, b) => { [r.canciones[a], r.canciones[b]] = [r.canciones[b], r.canciones[a]]; re(); };
  $('#cfg').onclick = () => hojaDatos(r);
  $$('[data-up]').forEach(b => b.onclick = () => swap(+b.dataset.up - 1, +b.dataset.up));
  $$('[data-dn]').forEach(b => b.onclick = () => swap(+b.dataset.dn, +b.dataset.dn + 1));
  $$('[data-rm]').forEach(b => b.onclick = () => { r.canciones.splice(+b.dataset.rm, 1); re(); });
  $$('[data-k]').forEach(x => x.onchange = () => { cambiarInicio(r.canciones[+x.dataset.k], x.value); persist(r); });
  $$('[data-q]').forEach(x => wirePerson(x, v => { const c = r.canciones[+x.dataset.q]; c.quien = v; persist(r);
    const p = $(`[data-sp="${x.dataset.q}"]`); if (p) p.innerHTML = sugItem(c); }));
  $$('[data-pa]').forEach(b => b.onclick = () => go(`#/reunion/${r.id}/editar/${b.dataset.pa}`));
  // Notas de la reunión: se escriben en una hoja; vacía = se quita. "+ Nota" la agrega al final (se mueve con ▲ ▼).
  $$('[data-ni]').forEach(b => b.onclick = () => { const c = r.canciones[+b.dataset.ni];
    hojaTexto('Nota de la reunión', c.nota, 1000, 'La primera línea es el título; lo demás se ve al tocarla. Vacía, se quita.', t => { if (t) c.nota = t; else r.canciones.splice(+b.dataset.ni, 1); re(); }); });
  $('#nn').onclick = () => hojaTexto('Nota de la reunión', '', 1000, 'La primera línea es el título (ej.: “Lectura”); abajo, lo que se dice o se lee. Después la movés con ▲ ▼.', t => { if (t) { r.canciones.push({ nota: t }); re(); } });
  const ad = $('#ad'), sg = $('#sg');
  // Al tocar el buscador aparece la lista completa; al escribir se va filtrando.
  const showSg = () => {
    const f = buscar(ad.value.trim());
    sg.innerHTML = f.map(x => songItem(x, 'data-a')).join('') || '<li class="empty">Sin resultados. Probá con otra palabra.</li>';
  };
  ad.oninput = showSg;
  ad.onfocus = ad.onclick = () => { if (sg.innerHTML) return; showSg(); openAnim(sg); };
  ad.onblur = () => setTimeout(() => { if (document.activeElement !== ad) sg.innerHTML = ''; }, 150);
  sg.onmousedown = e => e.preventDefault(); // que tocar una opción no cierre la lista antes del click
  // Al elegirla: "Como la última vez" (copia el arreglo de la última reunión donde se tocó) o "Versión base".
  sg.onclick = e => { const b = e.target.closest('[data-a]'); if (!b) return;
    const s = songBy(b.dataset.a); if (!s) return;
    const g = tonoPersona(r, s.id, r.director);
    const agregar = it => { if (g && it.tono !== g.t) cambiarInicio(it, g.t); r.canciones.push(it); re(); $('#ad')?.focus(); };
    const base = { id: rid(s), tono: g ? g.t : tonoInicial(s), quien: r.director, desde: 'base', arr: defArr(s) };
    const ult = ultimaVezItem(r, s.id);
    if (!ult) return agregar(base);
    ad.blur(); sg.innerHTML = '';
    hojaComoUltima(s, ult, base, agregar, g && g.t);
  };
  // ---- Crear medley: canciones (búsqueda en vivo) y tono de inicio; después se abre el editor de partes.
  const med = [], mbx = $('#mbx'), mbq = $('#mbq'), mbs = $('#mbs'), mbt = $('#mbt');
  let tonoElegido = false;
  let pintados = [];
  const pintaMed = sinAnim => {
    const A = sinAnim ? new Map() : medirFilas($('#mbl'), (li, k) => pintados[k]);
    $('#mbl').innerHTML = med.map((s, k) => `<li>${med.length > 1 ? `<button type="button" class="sh" data-mh="${k}" aria-label="Mover ${esc(s.titulo)} (flechas arriba y abajo)"><svg viewBox="0 0 18 18" aria-hidden="true"><path d="M3 5h12M3 9h12M3 13h12"/></svg></button>` : ''}<span class="num">${k + 1}</span>${(g => `<span class="mbn"><b>${esc(s.titulo)}</b>${g ? `<small class="sugp">${txtPersona(g)}</small>` : ''}</span><span class="key">${esc(g ? g.t : tonoInicial(s))}</span>`)(tonoPersona(r, s.id, r.director))}</li>`).join('');
    moverFilas(A, $('#mbl'), (li, k) => med[k]); pintados = med.slice();
    const L = [...$('#mbl').children];
    // Deslizar a la izquierda (o Suprimir en la manija) la quita; "Deshacer" la vuelve a su lugar.
    const quitar = k => { const [x] = med.splice(k, 1); pintaMed(); avisoDeshacer('Canción quitada', () => { med.splice(k, 0, x); pintaMed(); }); };
    deslizar(L, quitar);
    L.forEach((li, k) => { const h = li.querySelector('[data-mh]'); if (h) h.addEventListener('keydown', e => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); quitar(k); } }); });
    arrastrar($('#mbl'), L.map(li => [li]), L.map(li => li.querySelector('[data-mh]')), (a, b, tecla) => {
      const [x] = med.splice(a, 1); med.splice(b, 0, x); pintaMed(tecla); if (tecla) { const f = $(`[data-mh="${b}"]`); if (f) f.focus(); }
    });
    if (!tonoElegido) { const t = med[0] ? ((tonoPersona(r, med[0].id, r.director) || {}).t || tonoInicial(med[0])) : ''; mbt.innerHTML = KEYS.map(k => `<option${k === t ? ' selected' : ''}>${k}</option>`).join(''); }
    $('#mbok').disabled = med.length < 2;
  };
  $('#mb').onclick = () => { const abre = mbx.hidden; mbx.hidden = !abre; $('#mb').setAttribute('aria-expanded', String(abre)); if (abre) { pintaMed(); mbq.focus(); } };
  $('#mbc').onclick = () => { med.length = 0; tonoElegido = false; mbq.value = ''; mbs.innerHTML = ''; mbx.hidden = true; $('#mb').setAttribute('aria-expanded', 'false'); };
  mbt.onchange = () => { tonoElegido = true; };
  const showMb = () => {
    const f = buscar(mbq.value.trim());
    mbs.innerHTML = f.map(x => songItem(x, 'data-mb')).join('') || '<li class="empty">Sin resultados. Probá con otra palabra.</li>';
  };
  mbq.oninput = showMb;
  mbq.onfocus = mbq.onclick = () => { if (mbs.innerHTML) return; showMb(); openAnim(mbs); };
  mbq.onblur = () => setTimeout(() => { if (document.activeElement !== mbq) mbs.innerHTML = ''; }, 150);
  mbs.onmousedown = e => e.preventDefault();
  mbs.onclick = e => { const b = e.target.closest('[data-mb]'); if (!b) return; const s0 = songBy(b.dataset.mb); if (!s0) return;
    med.push(s0); mbq.value = ''; showMb(); pintaMed(); };
  $('#mbok').onclick = () => {
    if (med.length < 2) return;
    // Un medley es siempre modulante; sus partes son las de todas las canciones, en orden, cada una con su canción.
    r.canciones.push({ tipo: 'medley', tono: mbt.value, quien: r.director, canciones: med.map(s => ({ id: rid(s) })),
      arr: [].concat(...med.map(s => defArr(s).map(e => ({ ...e, cancion: s.id })))) });
    persist(r); go(`#/reunion/${r.id}/editar/${r.canciones.length - 1}`);
  };
  $('#ok').onclick = async () => { const b = $('#ok'); b.disabled = true; b.textContent = 'Guardando…'; await colaGuardar; go('#/reunion/' + r.id, 'back'); };
}

// ---------- Arrastre de grupos ----------
/**
 * Reordenar arrastrando: grupos[k] = elementos que se mueven juntos (una canción del medley con todas sus partes,
 * o un renglón); handles[k] = su manija. También con las flechas arriba/abajo cuando la manija tiene el foco.
 * onDrop(desde, hasta, conTeclado) recibe índices de grupo.
 */
/**
 * Deslizar hacia la izquierda para borrar: items[k] es el elemento; al soltar pasado un tercio del ancho, onBorrar(k).
 * La manija de arrastre (.h, .sh) no desliza. Si hubo deslizamiento, el toque no cuenta como click.
 */
function deslizar(items, onBorrar) {
  items.forEach((li, k) => {
    li.addEventListener('pointerdown', ev => {
      if (ev.button || ev.target.closest('.h, .sh, select, input')) return;
      const x0 = ev.clientX, y0 = ev.clientY; let dx = 0, activo = false;
      const mueve = e => {
        dx = Math.min(0, e.clientX - x0);
        if (!activo) { if (Math.abs(e.clientY - y0) > 12) return fin(); if (dx > -12) return; activo = true; li.setPointerCapture(e.pointerId); li.classList.add('swipe'); }
        li.style.translate = `${dx}px 0`; li.style.opacity = String(1 + dx / li.offsetWidth);
      };
      const fin = () => {
        li.removeEventListener('pointermove', mueve); li.removeEventListener('pointerup', suelta); li.removeEventListener('pointercancel', fin);
        if (!activo) return; li.classList.remove('swipe'); li.style.translate = ''; li.style.opacity = '';
        // El click que sigue al deslizamiento no abre nada.
        const tapa = e => { e.stopPropagation(); e.preventDefault(); };
        li.addEventListener('click', tapa, { capture: true, once: true }); setTimeout(() => li.removeEventListener('click', tapa, { capture: true }), 400);
      };
      const suelta = () => { const borra = activo && -dx > li.offsetWidth / 3;
        if (borra && !reduced()) { const t0 = li.style.translate, o0 = +li.style.opacity || 1; li.classList.add('ido'); fin();
          li.animate([{ translate: t0, opacity: o0 }, { translate: '-100% 0', opacity: 0 }], { duration: T.filaFuera, easing: EASE, fill: 'forwards' }).finished.then(() => onBorrar(k), () => {});
          return; }
        fin(); if (borra) onBorrar(k); };
      li.addEventListener('pointermove', mueve); li.addEventListener('pointerup', suelta); li.addEventListener('pointercancel', fin);
    });
  });
}

function arrastrar(lista, grupos, handles, onDrop) {
  handles.forEach((h, k) => {
    if (!h) return;
    h.addEventListener('keydown', ev => {
      const n = ev.key === 'ArrowUp' ? k - 1 : ev.key === 'ArrowDown' ? k + 1 : -1;
      if (n < 0 || n >= grupos.length) return; ev.preventDefault(); onDrop(k, n, true);
    });
    h.addEventListener('pointerdown', ev => {
      if (ev.button || grupos.length < 2) return; ev.preventDefault();
      const caja = g => ({ t: g[0].getBoundingClientRect().top + scrollY, b: g[g.length - 1].getBoundingClientRect().bottom + scrollY });
      const G = grupos.map(caja), mid = G.map(g => (g.t + g.b) / 2);
      const gap = k + 1 < G.length ? G[k + 1].t - G[k].b : G[k].t - G[k - 1].b, alto = G[k].b - G[k].t + gap;
      const y0 = ev.clientY + scrollY; let py = ev.clientY, dest = k, raf = 0;
      h.setPointerCapture(ev.pointerId); grupos[k].forEach(x => x.classList.add('lift')); lista.classList.add('drag'); lista.classList.toggle('grupo', grupos[k].length > 1);
      const pinta = () => {
        const dy = py + scrollY - y0, centro = mid[k] + dy;
        grupos[k].forEach(x => { x.style.translate = `0 ${dy}px`; });
        dest = k;
        for (let n = k + 1; n < G.length && centro > mid[n]; n++) dest = n;
        for (let n = k - 1; n >= 0 && centro < mid[n]; n--) dest = n;
        grupos.forEach((g, n) => { if (n === k) return; const d = n > k && n <= dest ? -alto : n < k && n >= dest ? alto : 0; g.forEach(x => { x.style.translate = d ? `0 ${d}px` : ''; }); });
      };
      // Cerca del borde de la pantalla se desplaza solo.
      const auto = () => { const v = py < 80 ? -10 : py > innerHeight - 80 ? 10 : 0; if (v) { scrollBy(0, v); pinta(); } raf = requestAnimationFrame(auto); };
      raf = requestAnimationFrame(auto);
      h.onpointermove = e2 => { py = e2.clientY; pinta(); };
      h.onpointerup = h.onpointercancel = () => {
        cancelAnimationFrame(raf); h.onpointermove = h.onpointerup = h.onpointercancel = null;
        // Primero se redibuja (así las filas se miden donde quedaron y se deslizan desde ahí) y después se limpia.
        if (dest !== k) onDrop(k, dest, false);
        grupos.forEach(g => g.forEach(x => { x.style.translate = ''; x.classList.remove('lift'); })); lista.classList.remove('drag', 'grupo');
      };
    });
  });
}

// ---------- Partes ----------
function parts(r, i, abrirTono) {
  const c = r.canciones[i]; if (!c || !itemOk(c)) return editSes(r);
  setTabs(null);
  // Canción o medley: SG = id → canción. En un medley cada parte dice de qué canción es (e.cancion).
  const medley = c.tipo === 'medley', ids = medley ? (c.canciones || []).map(x => x.id) : [c.id];
  const SG = {}; ids.forEach(id => { const x = songBy(id); if (x) SG[id] = x; });
  const idDe = e => medley ? e.cancion : c.id, AB_ = {}, ABde = id => AB_[id] || (AB_[id] = SG[id] ? blocksOf(SG[id]) : []);
  const blq = e => ABde(idDe(e))[e.src];
  const primera = SG[ids.find(id => SG[id])];
  // Letra de una parte para el resumen: sin "(Sube a X)"; si el bloque solo trae esa indicación, la del bloque que repite.
  const letraDe = (id, src) => SG[id] ? blockText(contenidoDe(SG[id], src)).filter(t => !SUBA.test(t)) : [];
  const letra = e => letraDe(idDe(e), e.src);
  const baseArr = () => medley ? [].concat(...ids.filter(id => SG[id]).map(id => defArr(SG[id]).map(e => ({ ...e, cancion: id })))) : defArr(SG[c.id]);
  // Tono de cada parte, calculado igual que en la hoja (tonosDelItem).
  const TD = tonosDelItem(c, SG), modul = TD.modulante, PT = TD.partes;
  const antI = j => { for (let k = j - 1; k >= 0; k--) if (!PT[k].transicion) return k; return -1; };
  const ant = j => { const k = antI(j); return k < 0 ? null : PT[k]; };
  const sig = j => { for (let k = j + 1; k < PT.length; k++) if (!PT[k].transicion) return PT[k]; return null; };
  // Con Modulante, un título que nombra un tono ("Inter para subir a A") va con el tono transportado.
  const nom = e => { const j = c.arr.indexOf(e), o = j >= 0 && modul ? PT[j] : null;
    return tituloTransportado(base(e.label || ''), o ? o.sh : 0) || '(inicio)'; };
  const opts = (t, extra) => extra + [...Array(12)].map((_, n) => tonoMas(/m$/.test(t) ? 'Cm' : 'C', n))
    .map(k => `<option value="${k}"${extra || intervalo(k, t) ? '' : ' selected'}>${esc(k)}</option>`).join('');
  const DIF = [[0, '='], [1, '+½'], [2, '+1'], [-1, '−½']];
  // Chip de tono: "E" si sigue igual que la parte anterior, "↑ A" / "↓ G" si cambia. Solo con Modulante.
  const chip = j => {
    const o = PT[j]; if (!modul || o.transicion) return '';
    if (antI(j) < 0) return `<span class="k" title="Tono de inicio">${esc(o.tono)}</span>`;
    const d = intervalo(ant(j).tono, o.tono), fl = d > 0 ? '↑ ' : d < 0 ? '↓ ' : '';
    return `<button type="button" class="k${d > 0 ? ' up' : d < 0 ? ' dn' : ''}" data-k="${j}" aria-haspopup="dialog" aria-label="Tono ${esc(o.tono)}${d ? (d > 0 ? ', sube' : ', baja') : ''}. Cambiar el tono de ${esc(nom(c.arr[j]))}">${fl}${esc(o.tono)}</button>`;
  };
  const nota = j => { const o = PT[j]; return o.transicion && modul ? `<div class="x">Toma el tono de la parte siguiente${o.ver ? ` · <i>${esc(o.tono)}</i>` : ''}</div>` : ''; };
  // "Mostrar igual": en las transiciones y en las partes con [ ], cuando la siguiente queda en el mismo tono
  // (los ( ) se ven siempre).
  const conPuente = e => { const b = blq(e); return !!(b && b.lines.some(l => l.modula)); };
  const mostrarDe = (e, j) => {
    const o = PT[j]; if (!sig(j) || !(o.transicion || conPuente(e)) || (o.cambia && !e.mostrar)) return '';
    return `<label><input type="checkbox" data-mi="${j}"${e.mostrar ? ' checked' : ''}> Mostrar igual ${o.transicion ? 'esta transición' : 'los acordes [ ]'}</label>`;
  };
  const secciones = c.arr.map((e, j) => [e, j]).filter(([e, j]) => !PT[j].transicion && blq(e))
    .filter(([e], k, a) => a.findIndex(([x]) => x.src === e.src && idDe(x) === idDe(e)) === k);
  // En un medley, el nombre de la canción va arriba de su primera parte (y cada vez que cambia de canción).
  const tituloDe = id => (SG[id] || {}).titulo || '';
  // Tramos seguidos de partes de una misma canción: se mueven juntos desde la manija del nombre de la canción.
  const tramos = []; c.arr.forEach((e, j) => { if (medley && j && idDe(c.arr[j - 1]) === idDe(e)) tramos[tramos.length - 1].b = j; else tramos.push({ a: j, b: j }); });
  const cancionDe = j => { if (!medley) return ''; const k = tramos.findIndex(t => t.a === j); if (k < 0) return ''; const tt = tituloDe(idDe(c.arr[j]));
    return `<div class="so">${tramos.length > 1 ? `<button type="button" class="sh" data-sh="${k}" aria-label="Mover ${esc(tt)} con todas sus partes (flechas arriba y abajo)"><svg viewBox="0 0 18 18" aria-hidden="true"><path d="M3 5h12M3 9h12M3 13h12"/></svg></button>` : ''}<span>${esc(tt)}</span></div>`; };
  const agregar = medley
    ? ids.filter(id => SG[id]).map(id => `<optgroup label="${esc(tituloDe(id))}">${ABde(id).filter(b => b.has).map(b => `<option value="${esc(id)}|${b.id}">${esc((b.label || '(inicio)') + ' — ' + (letraDe(id, b.id)[0] || 'instrumental'))}</option>`).join('')}</optgroup>`).join('')
    : ABde(c.id).filter(b => b.has).map(b => `<option value="${esc(c.id)}|${b.id}">${esc((b.label || '(inicio)') + ' — ' + (letraDe(c.id, b.id)[0] || 'instrumental'))}</option>`).join('');
  // Renglones de dinámica: slot j = antes de la parte j (e.dinAntes); slot n = al final (c.dinFin). ▲ ▼ los mueven de a un
  // lugar, cruzando partes; tocarlos los edita o quita.
  const slot = (j, crear) => { const o = j < c.arr.length ? c.arr[j] : c, k = j < c.arr.length ? 'dinAntes' : 'dinFin';
    if (crear && !o[k]) o[k] = []; return o[k] || []; };
  const limpiarSlot = j => { const o = j < c.arr.length ? c.arr[j] : c, k = j < c.arr.length ? 'dinAntes' : 'dinFin'; if (o[k] && !o[k].length) delete o[k]; };
  const nDl = () => { let n = 0; for (let j = 0; j <= c.arr.length; j++) n += slot(j).length; return n; };
  let pos = 0;
  const dlEd = j => { const L = slot(j); if (!j) pos = 0; return L.length ? `<div class="dled">${L.map((t, k) => { const q = pos++;
    return `<div class="dlr"><button type="button" class="dinb dlt" data-dl="${j}.${k}">▸ ${esc(t)}</button><button type="button" data-dlu="${j}.${k}" aria-label="Subir"${q ? '' : ' disabled'}>▲</button><button type="button" data-dld="${j}.${k}" aria-label="Bajar"${q < nDl() - 1 ? '' : ' disabled'}>▼</button></div>`; }).join('')}</div>` : ''; };
  const moverDl = (j, k, d) => { const L = slot(j, true), [t] = L.splice(k, 1);
    if (d < 0) { if (k > 0) L.splice(k - 1, 0, t); else slot(j - 1, true).push(t); }
    else { if (k < L.length) L.splice(k + 1, 0, t); else slot(j + 1, true).unshift(t); }
    for (let x = 0; x <= c.arr.length; x++) limpiarSlot(x); re(); };
  const MANIJA = '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M3 5h12M3 9h12M3 13h12"/></svg>';
  app.innerHTML = `${back()}<h2 class="title">${esc(tituloItem(c))}</h2><p class="meta">${medley ? 'Medley · ' : ''}Orden de las partes</p>
  <div class="modbox"><label class="sw"><input type="checkbox" id="mo"${modul ? ' checked' : ''}${medley ? ' disabled' : ''}> Modulante</label><p class="hint">${medley ? 'Un medley siempre permite cambiar de tono entre partes' : 'Permite cambiar de tono entre partes'}</p>
    <div class="edr"><label>Tono de inicio<select id="ti">${opts(c.tono || tonoInicial(primera), '')}</select></label></div></div>
  <ol class="pl">${c.arr.map((e, j) => `<li class="pc${PT[j].transicion ? ' tr' : ''}">${dlEd(j)}${cancionDe(j)}
    <button type="button" class="h" data-h="${j}" aria-label="Mover ${esc(nom(e))} (flechas arriba y abajo)">${MANIJA}</button>
    <div class="t"><b>${esc(nom(e))}</b><button type="button" class="rp${rOf(e) > 1 ? ' mas' : ''}" data-r="${j}" aria-haspopup="true" aria-expanded="false" aria-label="Repeticiones: ${rOf(e)}">x${rOf(e)}</button></div>
    ${chip(j)}<button type="button" class="m" data-o="${j}" aria-haspopup="true" aria-expanded="false" aria-label="Más opciones de ${esc(nom(e))}">⋯</button>
    <button type="button" class="pv" data-v="${j}" aria-expanded="false">${esc(letra(e)[0] || 'Sin letra (instrumental)')}</button>
    ${nota(j)}${e.din ? `<button type="button" class="dinb dinp" data-dn2="${j}">▸ ${esc(e.din)}</button>` : ''}
    <div class="pvb" hidden><div class="pvb-in">${letra(e).map(t => `<div>${esc(t)}</div>`).join('') || '<div>Sin letra (instrumental)</div>'}</div></div></li>`).join('')}</ol>
  ${dlEd(c.arr.length)}
  <div class="form"><label>Agregar parte<select id="ap"><option value="">Elegir…</option>${agregar}</select></label>
    ${modul ? `<label>+ Agregar sección (copia de una parte, con tono nuevo)<select id="as"><option value="">Elegir…</option>${secciones.map(([e, j]) => `<option value="${j}">${esc(nom(e) + ' — ' + PT[j].tono)}</option>`).join('')}</select></label>` : ''}
    <button type="button" id="rs">Volver al orden original</button><button type="button" class="primary" id="ok">Listo</button></div>`;
  // En un medley, el orden de las canciones (y el nombre "A + B + C") sigue a la primera parte de cada una.
  const ordenar = () => { if (!medley) return; const pos = id => { const k = c.arr.findIndex(e => e.cancion === id); return k < 0 ? 1e9 : k; };
    c.canciones = c.canciones.map((x, n) => [x, n]).sort((a, b) => pos(a[0].id) - pos(b[0].id) || a[1] - b[1]).map(a => a[0]); };
  const re = abrir => { ordenar(); persist(r); const y = scrollY; parts(r, i, abrir); scrollTo(0, y); };
  if (medley && tramos.length > 1) {
    const L = [...$('.pl').children];
    arrastrar($('.pl'), tramos.map(t => L.slice(t.a, t.b + 1)), tramos.map((t, k) => $(`[data-sh="${k}"]`)), (a, b, tecla) => {
      const bl = tramos.map(t => c.arr.slice(t.a, t.b + 1)), [x] = bl.splice(a, 1); bl.splice(b, 0, x); c.arr = [].concat(...bl); re();
      if (tecla) { const f = $(`[data-sh="${b}"]`); if (f) f.focus(); }
    });
  }
  $('#rs').onclick = () => { c.arr = baseArr(); re(); };
  $('#ok').onclick = async () => { await colaGuardar; go('#/reunion/' + r.id + '/editar', 'back'); };
  // La copia va sin pid: el motor le da uno nuevo (y la app lo toma al guardar).
  const copia = j => { const x = { ...c.arr[j] }; delete x.pid; delete x.din; delete x.dinAntes; return x; };
  // Dinámicas (prueba-guia): en el título de una parte, o renglón propio; vacía = se quita.
  const dinDe = (o, nomb) => hojaTexto(`Dinámica de ${nomb}`, o.din || '', 140,
    'Va al lado del título (en Intro, Inter y Final, abajo del título). La ven todos, en Cantante y Músico.', t => { if (t) o.din = t; else delete o.din; re(); });
  const renglon = (j, k) => hojaTexto('Renglón de dinámica', k == null ? '' : slot(j)[k], 140,
    k == null ? 'Va en su propio renglón. Después lo movés con ▲ ▼ (al principio, entre partes o al final).' : 'La ven todos, en Cantante y Músico.',
    t => { const L = slot(j, true); if (k == null) { if (t) L.push(t); } else if (t) L[k] = t; else L.splice(k, 1); limpiarSlot(j); re(); });
  $('#mo').onchange = e => { if (medley) return; c.modulante = e.target.checked; re(); };
  $('#ti').onchange = e => { cambiarInicio(c, e.target.value); re(); };
  const jk = b => b.split('.').map(Number);
  $$('[data-dl]').forEach(b => b.onclick = () => renglon(...jk(b.dataset.dl)));
  $$('[data-dlu]').forEach(b => b.onclick = () => moverDl(...jk(b.dataset.dlu), -1));
  $$('[data-dld]').forEach(b => b.onclick = () => moverDl(...jk(b.dataset.dld), 1));
  $$('[data-dn2]').forEach(b => b.onclick = () => { const e = c.arr[+b.dataset.dn2]; dinDe(e, nom(e)); });
  // "+ Agregar sección": copia de la parte elegida al final, medio tono arriba de la última parte.
  if ($('#as')) $('#as').onchange = e => { const j = +e.target.value; if (e.target.value === '' || !c.arr[j]) return;
    const x = copia(j), ult = [...PT].reverse().find(o => !o.transicion); delete x.mostrar;
    x.tono = tonoMas(ult ? ult.tono : c.tono, 1); c.arr.push(x); re(); };
  $$('[data-v]').forEach(b => b.onclick = () => {
    const li = b.closest('li'), box = li.querySelector('.pvb'), open = li.classList.toggle('open');
    b.setAttribute('aria-expanded', String(open));
    // Se abre y se cierra en el acto (sin animar el alto, que recalcula la página); al abrir, la vista previa aparece con un fundido corto.
    box.hidden = !open;
    if (open && !reduced()) box.animate([{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: 160, easing: EASE });
  });
  $('#ap').onchange = e => { const [id, n] = e.target.value.split('|'), b = ABde(id)[+n];
    if (b) { const x = { src: b.id, label: b.label, rep: 1 }; if (medley) x.cancion = id; c.arr.push(x); re(); } };

  // ---- Menús chicos (repeticiones y ⋯): flotan junto al botón; se cierran al tocar afuera, con Escape o al desplazar.
  let cerrarPop = null, popDe = null;
  const pop = (btn, cls, html, wire) => {
    const mismo = popDe === btn; if (cerrarPop) cerrarPop(); if (mismo) return;
    const p = document.createElement('div'); p.className = 'pop ' + cls; p.innerHTML = html; app.append(p);
    const b = btn.getBoundingClientRect(), W = document.documentElement.clientWidth;
    const izq = cls === 'step' ? b.left - 8 : b.right - p.offsetWidth;
    p.style.left = Math.max(8, Math.min(izq, W - p.offsetWidth - 8)) + 'px';
    p.style.top = (b.bottom + p.offsetHeight + 8 > innerHeight ? b.top - p.offsetHeight - 4 : b.bottom + 4) + 'px';
    const fuera = ev => { if (!p.contains(ev.target) && !btn.contains(ev.target)) cerrar(); };
    const tecla = ev => { if (ev.key === 'Escape') { cerrar(); btn.focus(); } };
    const cerrar = () => { p.remove(); btn.setAttribute('aria-expanded', 'false'); cerrarPop = popDe = null;
      document.removeEventListener('pointerdown', fuera, true); document.removeEventListener('keydown', tecla); removeEventListener('scroll', cerrar); };
    document.addEventListener('pointerdown', fuera, true); document.addEventListener('keydown', tecla); addEventListener('scroll', cerrar, { passive: true });
    btn.setAttribute('aria-expanded', 'true'); cerrarPop = cerrar; popDe = btn;
    wire(p, cerrar); const f = p.querySelector('button:not(:disabled), input'); if (f) f.focus({ preventScroll: true });
  };
  // Repeticiones: − x2 +, sin volver a dibujar la página (no cambia ningún tono).
  $$('[data-r]').forEach(btn => btn.onclick = () => {
    const e = c.arr[+btn.dataset.r];
    pop(btn, 'step', `<button type="button" data-s="-1" aria-label="Menos repeticiones">−</button><b aria-live="polite"></b><button type="button" data-s="1" aria-label="Más repeticiones">+</button>`, p => {
      const pinta = () => { const n = rOf(e); p.querySelector('b').textContent = 'x' + n; btn.textContent = 'x' + n;
        btn.classList.toggle('mas', n > 1); btn.setAttribute('aria-label', 'Repeticiones: ' + n);
        p.querySelector('[data-s="-1"]').disabled = n <= 1; p.querySelector('[data-s="1"]').disabled = n >= 9; };
      p.querySelectorAll('[data-s]').forEach(x => x.onclick = () => { e.rep = Math.max(1, Math.min(9, rOf(e) + +x.dataset.s)); persist(r); pinta(); });
      pinta();
    });
  });
  // Borrar una parte (deslizando a la izquierda o desde ⋯): sin confirmación, con "Deshacer".
  // Los renglones de dinámica de una parte borrada pasan a la siguiente (o al final); Deshacer los devuelve.
  const borrarParte = j => { const [x] = c.arr.splice(j, 1), m = (x.dinAntes || []).length; if (m) slot(j, true).unshift(...x.dinAntes); re();
    avisoDeshacer('Parte borrada', () => { if (m) { slot(j).splice(0, m); limpiarSlot(j); } c.arr.splice(j, 0, x); re(); }); };
  deslizar($$('.pl > .pc'), borrarParte);
  // ⋯: Duplicar, Mostrar igual (solo donde corresponde) y Quitar.
  $$('[data-o]').forEach(btn => btn.onclick = () => {
    const j = +btn.dataset.o, e = c.arr[j], mi = mostrarDe(e, j);
    pop(btn, 'menu', `<button type="button" data-a="din">Dinámica…</button><button type="button" data-a="dup">Duplicar</button>${mi}<div class="sep"></div><button type="button" class="del" data-a="del">Quitar</button>`, (p, cerrar) => {
      p.querySelector('[data-a="din"]').onclick = () => { cerrar(); dinDe(e, nom(e)); };
      p.querySelector('[data-a="dup"]').onclick = () => { cerrar(); c.arr.splice(j + 1, 0, copia(j)); re(); };
      p.querySelector('[data-a="del"]').onclick = () => { cerrar(); borrarParte(j); };
      const x = p.querySelector('[data-mi]'); if (x) x.onchange = () => { if (x.checked) e.mostrar = true; else delete e.mostrar; cerrar(); re(); };
    });
  });

  // ---- Hoja de tono: =, +½, +1, −½ respecto de la parte anterior, o un tono de los 12. Se aplica al tocar; "Listo" cierra.
  const hoja = (j, sinAnim) => {
    const o = PT[j], k = antI(j); if (k < 0 || !modul || o.transicion) return;
    const a = PT[k], e = c.arr[j], d = intervalo(a.tono, o.tono);
    // Tono original: el que tendría la parte sin tono elegido.
    const sinTono = c.arr.map((x, n) => { if (n !== j) return x; const y = { ...x }; delete y.tono; return y; });
    const orig = tonosDelItem({ ...c, arr: sinTono }, SG).partes[j].tono;
    const doce = [...Array(12)].map((_, n) => tonoMas(/m$/.test(o.tono) ? 'Cm' : 'C', n));
    const w = document.createElement('div'); w.className = 'tsheetw';
    w.innerHTML = `<div class="veil"></div><div class="tsheet" role="dialog" aria-modal="true" aria-labelledby="sh-t"><div class="bar"></div>
      <h3 id="sh-t">Tono de ${esc(nom(e))}</h3><p>Respecto de la parte anterior (${esc(nom(c.arr[k]))}, en ${esc(a.tono)})</p>
      <div class="rel">${DIF.map(([n, t]) => `<button type="button" data-n="${n}" aria-pressed="${d === n}">${t}<small>${n ? esc(tonoMas(a.tono, n)) : 'igual'}</small></button>`).join('')}</div>
      <h4>O elegí el tono</h4>
      <div class="keys">${doce.map(t => `<button type="button" data-tk="${t}"${intervalo(t, orig) ? '' : ' class="orig"'} aria-pressed="${!intervalo(t, o.tono)}">${esc(t)}</button>`).join('')}</div>
      <div class="orig-n">Tono original: ${esc(orig)}</div>
      <button type="button" class="primary ok">Listo</button></div>`;
    app.append(w);
    const chipBtn = () => $(`[data-k="${j}"]`);
    const cerrar = () => { cerrarHoja(w); document.removeEventListener('keydown', tecla); const b = chipBtn(); if (b) b.focus(); };
    const tecla = ev => { if (ev.key === 'Escape') cerrar(); };
    document.addEventListener('keydown', tecla);
    // Elegir el tono original quita el tono elegido (vuelve a seguir a la parte anterior como en la canción).
    const poner = t => { if (!intervalo(t, orig)) delete e.tono; else e.tono = t; document.removeEventListener('keydown', tecla); re(j); };
    w.querySelector('.veil').onclick = cerrar; w.querySelector('.ok').onclick = cerrar;
    w.querySelectorAll('[data-n]').forEach(b => b.onclick = () => poner(tonoMas(a.tono, +b.dataset.n)));
    w.querySelectorAll('[data-tk]').forEach(b => b.onclick = () => poner(b.dataset.tk));
    (w.querySelector('.tsheet [aria-pressed="true"]') || w.querySelector('.ok')).focus({ preventScroll: true });
    abrirHoja(w, sinAnim);
  };
  $$('[data-k]').forEach(b => b.onclick = () => hoja(+b.dataset.k));
  if (abrirTono != null) hoja(abrirTono, true);

  // ---- Mover: arrastrando la manija ≡, o con las flechas arriba/abajo cuando la manija tiene el foco.
  const lista = $('.pl');
  const mover = (a, b) => { const [x] = c.arr.splice(a, 1); c.arr.splice(b, 0, x); re(); };
  $$('[data-h]').forEach(h => {
    h.onkeydown = ev => {
      const j = +h.dataset.h, n = ev.key === 'ArrowUp' ? j - 1 : ev.key === 'ArrowDown' ? j + 1 : -1;
      if (n < 0 || n >= c.arr.length) return; ev.preventDefault(); mover(j, n); const f = $(`[data-h="${n}"]`); if (f) f.focus();
    };
    h.onpointerdown = ev => {
      if (ev.button || c.arr.length < 2) return; ev.preventDefault();
      const j = +h.dataset.h, li = h.closest('li'), items = [...lista.children];
      const top = x => x.getBoundingClientRect().top + scrollY;
      const tops = items.map(top), mid = items.map((x, k) => tops[k] + x.offsetHeight / 2);
      const paso = li.offsetHeight + (items.length > 1 ? (j ? tops[j] - tops[j - 1] - items[j - 1].offsetHeight : tops[1] - tops[0] - items[0].offsetHeight) : 0);
      const y0 = ev.clientY + scrollY; let py = ev.clientY, dest = j, raf = 0;
      h.setPointerCapture(ev.pointerId); li.classList.add('lift'); lista.classList.add('drag');
      const pinta = () => {
        const dy = py + scrollY - y0, centro = mid[j] + dy; li.style.translate = `0 ${dy}px`;
        dest = j;
        for (let k = j + 1; k < items.length && centro > mid[k]; k++) dest = k;
        for (let k = j - 1; k >= 0 && centro < mid[k]; k--) dest = k;
        items.forEach((x, k) => { if (k === j) return; const s = k > j && k <= dest ? -paso : k < j && k >= dest ? paso : 0; x.style.translate = s ? `0 ${s}px` : ''; });
      };
      // Cerca del borde de la pantalla se desplaza solo, para poder llevar la parte lejos.
      const auto = () => { const v = py < 80 ? -10 : py > innerHeight - 80 ? 10 : 0; if (v) { scrollBy(0, v); pinta(); } raf = requestAnimationFrame(auto); };
      raf = requestAnimationFrame(auto);
      h.onpointermove = e2 => { py = e2.clientY; pinta(); };
      h.onpointerup = h.onpointercancel = () => {
        cancelAnimationFrame(raf); h.onpointermove = h.onpointerup = h.onpointercancel = null;
        items.forEach(x => { x.style.translate = ''; }); li.classList.remove('lift'); lista.classList.remove('drag');
        if (dest !== j) mover(j, dest);
      };
    };
  });
}

// ---------- Ajustes (cuenta de Google y administración) ----------
// { token, email, exp, rol }: rol = 'duenio' | 'admin' | 'usuario', lo dice el motor (miRol, SPEC §13.1). se guarda en este dispositivo hasta que vence el token de Google (~1 h);
// después Google vuelve a ingresar solo (auto_select) o pregunta con un toque.
const ADM_KEY = 'cancionero.admin';
const jwtDe = t => { try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch (e) { return {}; } };
let ADMIN = (() => { try { const a = JSON.parse(localStorage.getItem(ADM_KEY)); return a && a.exp * 1000 > Date.now() + 60000 ? a : null; } catch (e) { return null; } })();
// Hash corto del email de la sesión (igual que hashCuenta_ del motor): para saber si un link es propio sin mandar emails.
// En el modo demo, "demo" (los links que se cargan ahí quedan a nombre de "Vos").
let MI_H = DEMO ? 'demo' : '';
async function calcularMiHash() {
  if (DEMO) return; if (!ADMIN || !ADMIN.email || !crypto.subtle) { MI_H = ''; return; }
  try { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ADMIN.email.trim().toLowerCase()));
    MI_H = [...new Uint8Array(d)].slice(0, 6).map(b => b.toString(16).padStart(2, '0')).join(''); } catch (e) { MI_H = ''; }
}
calcularMiHash();
const setAdmin = tok => {
  if (!tok) { ADMIN = null; try { localStorage.removeItem(ADM_KEY); localStorage.removeItem('cancionero.cuentas'); localStorage.removeItem('cancionero.mias'); } catch (e) {}
    try { MIAS = []; MIAS_PEDIDAS = false; } catch (e) {} MI_H = ''; return; }   // las cargas propias se vuelven a pedir al ingresar
  const j = jwtDe(tok); ADMIN = { token: tok, email: j.email || '', exp: j.exp || 0 };
  try { localStorage.setItem(ADM_KEY, JSON.stringify(ADMIN)); } catch (e) {}
  calcularMiHash();
};
const ROLES = { duenio: 'Dueño', admin: 'Administrador', usuario: 'Usuario' };
const GLOG_HTML = '<div class="glog"><button type="button" class="primary" id="glog" tabindex="-1" aria-hidden="true">Iniciar sesión</button><div id="gbtn" class="gbtn"></div></div><p class="err" id="er" role="alert"></p>';
/** Arma el ingreso de Google sobre GLOG_HTML (ya en la página); al entrar guarda la sesión y llama a alEntrar. */
function botonGoogle(alEntrar) {
  loadGsi().then(() => {
    google.accounts.id.initialize({ client_id: CONFIG.googleClientId, callback: r => { setAdmin(r.credential); alEntrar(); } });
    const g = $('#gbtn'); if (!g) return;
    google.accounts.id.renderButton(g, { type: 'standard', size: 'large', text: 'signin', locale: 'es', width: Math.max(200, Math.min(400, Math.round($('#glog').getBoundingClientRect().width))) });
  }).catch(e => { const er = $('#er'); if (er) er.textContent = e.message; });
}
/** Pide al motor el rol de la cuenta y lo guarda con la sesión. Si el token no sirve, cierra la sesión. */
async function pedirRol() {
  if (!ADMIN || !ds.miRol) return;
  try { const x = await ds.miRol(ADMIN.token); if (!ADMIN) return; ADMIN.rol = x.rol; ADMIN.email = x.email || ADMIN.email;
    try { localStorage.setItem(ADM_KEY, JSON.stringify(ADMIN)); } catch (e) {} }
  catch (x) { if (x.code === 'cuenta') setAdmin(null); else throw x; }
}
const GSI = 'https://accounts.google.com/gsi/client';
const loadGsi = () => window.google?.accounts?.id ? Promise.resolve() : new Promise((ok, ko) => {
  const s = document.createElement('script'); s.src = GSI; s.async = true; s.onload = ok; s.onerror = () => ko(new Error('No se pudo cargar el ingreso de Google.')); document.head.appendChild(s);
});

// Versión cargada (v85): la dice el service worker que sirvió la página (VERSION de sw.js), así se actualiza sola con
// cada versión nueva. Sin service worker, se lee sw.js. Se muestra corta: "v85".
// Instalar la app (v86): solo en el navegador; abierta como app instalada no se muestra. Chrome / Edge avisan con
// "beforeinstallprompt" cada vez que se puede instalar (aunque antes se haya cerrado su cartel): se guarda y el botón de
// Ajustes lo usa. Sin ese aviso (iPhone, Firefox, o ya instalada) el botón explica cómo hacerlo a mano.
let PEDIR_INSTALAR = null;
const comoApp = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
addEventListener('beforeinstallprompt', e => { PEDIR_INSTALAR = e; });
addEventListener('appinstalled', () => { PEDIR_INSTALAR = null; const b = $('#inst'); if (b) { b.closest('section').querySelector('.hint').textContent = 'Listo: la app quedó instalada. Abrila desde la pantalla de inicio del teléfono.'; b.remove(); } });
function seccionInstalar() {
  if (comoApp()) return '';
  return `<section class="adm"><h3>Instalar la app</h3><p class="hint">Queda en la pantalla de inicio y abre sin internet.</p>
    <button type="button" class="primary" id="inst">Instalar en este dispositivo</button><p class="hint" id="insth" role="status"></p></section>`;
}
function activarInstalar() {
  const b = $('#inst'); if (!b) return;
  b.onclick = async () => {
    const h = $('#insth');
    if (PEDIR_INSTALAR) { const e = PEDIR_INSTALAR; PEDIR_INSTALAR = null; e.prompt();
      const r = await e.userChoice.catch(() => null); if (r && r.outcome !== 'accepted') h.textContent = 'No se instaló. Podés volver a tocar el botón cuando quieras.'; return; }
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    h.innerHTML = ios ? 'En Safari: tocá <b>Compartir</b> (el cuadrado con la flecha) y después <b>Agregar a inicio</b>.'
      : 'Abrí el menú del navegador (<b>⋮</b>) y tocá <b>Instalar app</b> o <b>Agregar a la pantalla principal</b>. Si no aparece, puede que ya esté instalada: buscala en la pantalla de inicio.';
  };
}

function versionApp() {
  const corta = v => (String(v).match(/^v\d+/) || [''])[0];
  const leer = () => fetch('sw.js', { cache: 'no-store' }).then(r => r.text()).then(t => corta((t.match(/VERSION = '([^']+)'/) || [])[1] || '')).catch(() => '');
  const c = navigator.serviceWorker?.controller; if (!c) return leer();
  return new Promise(ok => { const m = new MessageChannel(), t = setTimeout(() => leer().then(ok), 800);
    m.port1.onmessage = e => { clearTimeout(t); ok(corta(e.data)); }; c.postMessage('version', [m.port2]); });
}

function settings() {
  setTabs(null); document.body.dataset.screen = 'ajustes';
  const st = ds.status();
  app.innerHTML = `<h2 class="title">Ajustes</h2>
    <p class="meta">${esc(INFO.nombre || (DEMO ? 'Modo demo' : ''))}${INFO.actualizado ? ' · canciones importadas el ' + esc(fmt(INFO.actualizado.slice(0, 10))) : ''}</p>
    ${seccionInstalar()}
    <section class="adm"><h3>Pantalla</h3><p class="hint">Solo en este dispositivo.</p>
      ${'wakeLock' in navigator ? `<label class="encd"><input type="checkbox" role="switch" id="encendida"${P.encendida ? ' checked' : ''}><span>Pantalla siempre encendida<small>Mientras la app esté abierta, el teléfono no se apaga solo.</small></span></label>` : ''}
      <div class="seg" role="radiogroup" aria-label="Modo de pantalla">${[['', 'Automático'], ['light', 'Claro'], ['dark', 'Oscuro']].map(([v, t]) =>
        `<button type="button" role="radio" data-tema="${v}" aria-checked="${(P.tema || '') === v}">${t}</button>`).join('')}</div>
      ${Object.keys(TEMAS).length ? `<h3>Tema</h3><p class="hint">Al tocar otro, se ve antes de aplicarlo.</p>
      <div class="seg" role="radiogroup" aria-label="Tema">${[['', 'Zafiro'], ...Object.entries(TEMAS).map(([v, x]) => [v, x.nombre])].map(([v, t]) =>
        `<button type="button" role="radio" data-estilo="${v}" aria-checked="${(TEMAS[P.estilo] ? P.estilo : '') === v}">${esc(t)}</button>`).join('')}</div>` : ''}</section>
    <section class="adm"><h3 id="admt">${esAdmin() ? 'Administración' : 'Cuenta'}</h3><div id="adm"></div></section>
`;
  activarInstalar();
  $('#encendida') && ($('#encendida').onchange = e => { P.encendida = e.target.checked; savePrefs(); mantenerEncendida(); });
  if (!VER) versionApp().then(v => { VER = [v, CONFIG.versionMotor?.[CONFIG.entorno] && 'motor ' + CONFIG.versionMotor[CONFIG.entorno]].filter(Boolean).join(' · '); paintStatus(); });
  $$('[data-tema]').forEach(b => b.onclick = () => { P.tema = b.dataset.tema; savePrefs(); aplicarTema();
    $$('[data-tema]').forEach(x => x.setAttribute('aria-checked', String(x === b))); });
  // Tema (v82): el que está puesto no hace nada; otro abre la vista previa, y "Aplicar" lo deja guardado en este dispositivo.
  $$('[data-estilo]').forEach(b => b.onclick = () => {
    const e = b.dataset.estilo; if (e === (TEMAS[P.estilo] ? P.estilo : '')) return;
    abrirVista(e, b, () => { P.estilo = e; savePrefs(); aplicarTema();
      $$('[data-estilo]').forEach(x => x.setAttribute('aria-checked', String(x.dataset.estilo === e))); listo(); });
  });
  const box = $('#adm');
  if (DEMO || !ds.importar) { box.innerHTML = '<p class="hint">En modo demo no hay acciones de administrador.</p>'; return; }
  if (!CONFIG.googleClientId) { box.innerHTML = '<p class="hint">El ingreso de administrador todavía no está configurado.</p>'; return; }
  if (!st.online) { box.innerHTML = '<p class="hint">Hace falta conexión.</p>'; return; }
  if (ADMIN && ADMIN.exp * 1000 < Date.now() + 60000) setAdmin(null);
  if (!ADMIN) {
    // Botón propio "Iniciar sesión" (estilo de la app, sin el nombre de la cuenta): el botón de Google va encima,
    // invisible, así el toque lo recibe Google (es la única forma de abrir su ingreso sin el cartel emergente).
    box.innerHTML = '<p class="hint">Con tu cuenta de Google.</p>' + GLOG_HTML;
    botonGoogle(() => settings());
    return;
  }
  // Sin rol todavía (recién ingresó, o sesión guardada de antes de los roles): se lo pide al motor y vuelve a armar.
  if (!ADMIN.rol) { box.innerHTML = '<p class="hint">Revisando tu cuenta…</p><p class="err" id="er" role="alert"></p>';
    pedirRol().then(() => { if (document.body.dataset.screen === 'ajustes') settings(); }).catch(e => { const er = $('#er'); if (er) er.textContent = e.message; });
    return; }
  const sesion = `<div class="sesion"><p class="hint">Ingresaste como <b>${esc(ADMIN.email)}</b> · ${esc(ROLES[ADMIN.rol] || ADMIN.rol)}</p><button type="button" id="out">Cerrar sesión</button></div>`;
  if (!esAdmin()) {
    box.innerHTML = '<div id="mpl"></div><h3 class="ctah">Mis canciones cargadas</h3><div id="mcs"><p class="hint">Cargando…</p></div>' + sesion;
    misCargasUI(); misPedidosLinkUI();
    $('#out').onclick = () => { setAdmin(null); window.google?.accounts?.id?.disableAutoSelect(); settings(); };
    return;
  }
  // v91: primero Importar (lo que se usa); la sesión y "Cerrar sesión" (en rojo) quedan abajo de todo.
  box.innerHTML = `<button type="button" class="primary" id="imp">Importar canciones de Drive</button>
    <p class="hint">Convierte los Word de “Letra y Acordes”. Solo procesa los nuevos o modificados; si son muchos puede tardar varios minutos.</p>
    <div id="res" role="status"></div>
    <button type="button" class="rvbtn" id="rvb">Revisiones pendientes${REV_N ? ` <span class="rvn">${REV_N}</span>` : ''}</button>
    ${ADMIN.rol === 'duenio' ? '<h3 class="ctah" id="avh">Avisos</h3><div id="avs"><p class="hint">Cargando…</p></div>' : ''}
    ${ADMIN.rol === 'duenio' ? '<h3 class="ctah">Cuentas</h3><div id="ctas"><p class="hint">Cargando…</p></div>' : ''}
    ${sesion}`;
  $('#rvb').onclick = () => go('#/ajustes/revisiones');
  contarRevisiones(true);
  if (ADMIN.rol === 'duenio') { avisosDuenio(); cuentasDuenio(); }
  $('#out').onclick = () => { setAdmin(null); window.google?.accounts?.id?.disableAutoSelect(); settings(); };
  $('#imp').onclick = async () => {
    const b = $('#imp'), res = $('#res'); b.disabled = true;
    try {
      // Cada tanda dura hasta ~4,5 min en el motor. Si el motor dice "ocupado" (la tanda anterior sigue
      // corriendo) o se corta la conexión, se espera 30 s y se reintenta solo, sin perder el avance.
      let r = null, n = 0, esperas = 0, prog = '';
      const espera = s => new Promise(ok => setTimeout(ok, s * 1000));
      while (n < 40 && esperas < 30) {
        res.innerHTML = `<p class="hint">Importando${n ? ' (tanda ' + (n + 1) + ')' : ''}${prog}… no cierres esta pantalla.</p>`;
        try { r = await ds.importar(ADMIN.token); esperas = 0; }
        catch (x) {
          if (x.code === 'admin' && ADMIN.exp * 1000 < Date.now()) throw Object.assign(new Error('La sesión de Google venció. Volvé a ingresar y tocá Importar: sigue desde donde quedó.'), { code: 'admin' });
          if (x.code && x.code !== 'ocupado') throw x;
          esperas++;
          res.innerHTML = `<p class="hint">Esperando que termine la tanda anterior${prog}… reintento en 30 s.</p>`;
          await espera(30); continue;
        }
        n++;
        if (r.total) prog = ` · ${r.listos} de ${r.total} canciones`;
        if (r.completo) break;
      }
      if (!r) throw new Error('El motor no respondió. Probá de nuevo en unos minutos: sigue desde donde quedó.');
      res.innerHTML = r.completo
        ? `<p class="ok">Listo: ${r.importadas} canciones.${r.fallidas.length ? ' Con problemas:' : ''}</p>${r.fallidas.length ? '<ul class="fails">' + r.fallidas.map(f => `<li><b>${esc(f.archivo)}</b>: ${esc(f.error)}</li>`).join('') + '</ul>' : ''}`
        : `<p class="err">Quedaron ${r.pendientes} archivos sin procesar. Tocá de nuevo para seguir.</p>`;
      if (r.completo) { await load(true); INFO = await ds.info().catch(() => INFO); paintStatus(); }
    } catch (x) {
      if (x.code === 'admin') setAdmin(null);
      res.innerHTML = `<p class="err">${esc(x.message)}</p>`;
    } finally { b.disabled = false; }
  };
}

// ---------- Borrar canción (01-12-2026, SPEC §13.1) ----------
// Dueño y Administrador: "Borrar canción". La cargada desde la app deja de verse; la de un Word manda el Word a la
// papelera del Drive (recuperable 30 días). Un Usuario con cuenta: "Pedir que la borren" (llega a Ajustes de los admins).
// Quien cargó una canción la puede borrar mientras siga sin revisar (01-12-2026): cargó mal y la quiere volver a cargar.
// Las suyas: las que publicó desde este teléfono, más las que dice el motor (misCargas, una vez por sesión).
const MIAS_KEY = 'cancionero.mias';
let MIAS = (() => { try { return JSON.parse(localStorage.getItem(MIAS_KEY)) || []; } catch (e) { return []; } })(), MIAS_PEDIDAS = false;
const guardarMias = () => { try { localStorage.setItem(MIAS_KEY, JSON.stringify(MIAS.slice(-200))); } catch (e) {} };
const esMia = s => /^n-/.test(s.id) && s.estado === 'nueva' && MIAS.includes(s.id);
function zonaBorrar(s) {
  if (DEMO || !ADMIN || ADMIN.exp * 1000 < Date.now() + 60000 || !ADMIN.rol) return '';
  return `<div class="borrarc" id="bzc">${esAdmin() || esMia(s)
    ? '<button type="button" class="danger-l" id="bzb">Borrar canción</button>'
    : '<button type="button" class="danger-l" id="bzp">Pedir que la borren</button>'}<div id="bza"></div></div>`;
}
function quitarCancion(id) {
  SONGS = SONGS.filter(x => x.id !== id); armarGrupos();
  ds.refresh().catch(() => {});                      // la lista guardada se actualiza por detrás
}
function activarBorrar(s) {
  const a = $('#bza'); if (!a) return;
  // Usuario en una canción nueva que no figura como suya: se pregunta al motor una vez y, si es suya, aparece Borrar.
  if (!esAdmin() && !esMia(s) && /^n-/.test(s.id) && s.estado === 'nueva' && !MIAS_PEDIDAS && ds.misCargas) {
    MIAS_PEDIDAS = true;
    ds.misCargas(ADMIN.token).then(L => { MIAS = [...new Set(MIAS.concat(L || []))]; guardarMias();
      const z = $('#bzc'); if (z && esMia(s)) { z.outerHTML = zonaBorrar(s); activarBorrar(s); } }).catch(() => {});
  }
  const b = $('#bzb'), p = $('#bzp');
  if (b) b.onclick = () => {
    const word = !/^n-/.test(s.id);
    a.innerHTML = confirmHTML(`¿Borrar “${esc(s.titulo)}”? ${word ? 'El Word va a la papelera del Drive (se puede recuperar durante 30 días) y la canción deja de verse en la app.' : 'Deja de verse en la app.'}`, 'Sí, borrar', true);
    abrirAviso(a); a.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' });
    a.querySelector('#n').onclick = () => cerrarAviso(a);
    a.querySelector('#y').onclick = async e => {
      e.target.disabled = true; e.target.textContent = 'Borrando…';
      try { await ds.borrarCancion(ADMIN.token, rid(s)); await quitarCancion(rid(s)); toast('Canción borrada.'); go('#/canciones'); }
      catch (x) { if (x.code === 'admin' || x.code === 'cuenta') setAdmin(null); a.innerHTML = `<p class="err">${esc(x.message)}</p>`; }
    };
  };
  if (p) p.onclick = () => {
    a.innerHTML = `<div class="askf confirm" role="dialog" aria-label="Pedir que la borren"><p class="cq">Se lo pedimos a los administradores. ¿Por qué habría que borrarla? (opcional)</p>
      <textarea id="bzm" rows="2" maxlength="300" placeholder="Por ejemplo: está repetida"></textarea>
      <div class="cbtn"><button type="button" class="neutro" id="n">Cancelar</button><button type="button" class="primary" id="y">Enviar pedido</button></div></div>`;
    abrirAviso(a); $('#bzm').focus();
    a.querySelector('#n').onclick = () => cerrarAviso(a);
    a.querySelector('#y').onclick = async e => {
      e.target.disabled = true;
      try { const r = await ds.pedirBorrar(ADMIN.token, rid(s), $('#bzm').value); a.innerHTML = `<p class="hint">${r && r.ya ? 'Ya lo habías pedido: está esperando que lo vea un administrador.' : 'Listo: un administrador lo va a revisar.'}</p>`; }
      catch (x) { if (x.code === 'cuenta') setAdmin(null); a.innerHTML = `<p class="err">${esc(x.message)}</p>`; }
    };
  };
}
// ---------- Revisiones pendientes (fase 7, SPEC §13.4) ----------
// Dueño y Administrador: las cargas sin revisar (publicadas, solo letra y no publicadas) y los pedidos de borrar.
// Cada carga: ver la canción, ver el texto como se pegó, Corregir (abre el armador con lo pegado), Aprobar o Rechazar
// (motivo opcional, que ve quien la cargó). Aprobar saca "Nueva · sin revisar"; rechazar la saca de la app.
// El numerito (cuántas hay) va en la pestaña Ajustes de la barra de abajo y en Ajustes.
let REV_N = 0, REV_AT = 0, CORRIGE = null;
const ESTADO_CARGA = { publicada: 'Publicada', 'solo-letra': 'Publicada solo con la letra', guardada: 'No publicada (no se leyó la letra)' };
function pintarNumerito() {
  const g = document.querySelector('[data-tab="ajustes"]'); if (!g) return;   // v160: en la pestaña Ajustes de la barra (antes, el engranaje)
  let n = g.querySelector('.rvn');
  if (!REV_N) { n && n.remove(); g.removeAttribute('aria-label'); return; }
  if (!n) { n = document.createElement('span'); n.className = 'rvn'; g.append(n); }
  n.textContent = REV_N > 99 ? '99+' : REV_N;
  g.setAttribute('aria-label', `Ajustes (${REV_N} revisiones pendientes)`);
}
function contarRevisiones(ya) {
  if (DEMO || !ds.revisiones || !esAdmin() || !ADMIN || ADMIN.exp * 1000 < Date.now() + 60000) { REV_N = 0; pintarNumerito(); return; }
  if (!ya && Date.now() - REV_AT < 120000) { pintarNumerito(); return; }
  REV_AT = Date.now();
  ds.revisiones(ADMIN.token).then(r => { REV_N = r.cargas.length + r.pedidos.length + (r.sugerencias || []).length; pintarNumerito();
    const b = $('#rvb'); if (b) b.innerHTML = `Revisiones pendientes${REV_N ? ` <span class="rvn">${REV_N}</span>` : ''}`; }).catch(() => {});
}
function revisiones() {
  setTabs(null); document.body.dataset.screen = 'revisiones';
  app.innerHTML = `${back()}<h2 class="title">Revisiones pendientes</h2><div id="rvs"><p class="hint">Cargando…</p></div>`;
  if (DEMO || !esAdmin() || !ADMIN || ADMIN.exp * 1000 < Date.now() + 60000) { $('#rvs').innerHTML = '<p class="hint">Iniciá sesión como administrador en Ajustes.</p>'; return; }
  const box = $('#rvs');
  const pintar = r => {
    const Sg = r.sugerencias || [];
    REV_N = r.cargas.length + r.pedidos.length + Sg.length; REV_AT = Date.now(); pintarNumerito();
    const C = r.cargas, Pd = r.pedidos.filter(p => p.tipo !== 'link' && p.tipo !== 'dato'), Pl = r.pedidos.filter(p => p.tipo === 'link'), Pdt = r.pedidos.filter(p => p.tipo === 'dato');
    box.innerHTML = `<h3 class="ctah">Canciones cargadas${C.length ? ` (${C.length})` : ''}</h3>
      ${C.length ? `<ul class="ctas rvl">${C.map(c => `<li data-c="${esc(c.id)}"><div class="ctan">
        <b>${esc(c.titulo)}${c.datos && c.datos.interprete ? ' · ' + esc(c.datos.interprete) : ''}</b>
        <span>${esc(ESTADO_CARGA[c.estado] || c.estado)}${c.motivo && c.estado !== 'publicada' ? ' · ' + esc(c.motivo) : ''}</span>
        <span>${esc(c.nombre || c.email)}${c.nombre ? ' (' + esc(c.email) + ')' : ''} · ${esc(fechaHora(c.fecha))}</span>
        <details class="rvorig"><summary>Texto como se pegó</summary><pre>${esc(c.original || c.texto || '')}</pre></details>
        <span class="pdb">${c.estado !== 'guardada' ? `<button type="button" data-ver="${esc(c.id)}">Ver canción</button>` : ''}<button type="button" data-cor="${esc(c.id)}">Corregir</button>
          ${c.estado !== 'guardada' ? `<button type="button" class="primary" data-apr="${esc(c.id)}">Aprobar</button>` : ''}<button type="button" class="danger-l" data-rec="${esc(c.id)}">Rechazar</button></span>
        <div class="rva"></div></div></li>`).join('')}</ul>` : '<p class="hint">No hay canciones para revisar.</p>'}
      <h3 class="ctah">Pedidos de borrar${Pd.length ? ` (${Pd.length})` : ''}</h3>
      ${Pd.length ? `<ul class="ctas avs">${Pd.map(p => `<li class="nuevo"><div class="ctan">
        <b>${esc(p.titulo)}${p.interprete ? ' · ' + esc(p.interprete) : ''}</b>
        <span>${esc(p.nombre || p.quien)}${p.motivo ? ': «' + esc(p.motivo) + '»' : ''} · ${esc(fechaHora(p.fecha))}</span>
        <span class="pdb"><button type="button" class="danger-l" data-pb="${esc(p.cancion)}">Ver canción</button><button type="button" data-pd="${esc(p.id)}">Descartar</button></span></div></li>`).join('')}</ul>` : '<p class="hint">Sin pedidos.</p>'}
      ${Pdt.length ? `<h3 class="ctah">Datos cargados (${Pdt.length})</h3><ul class="ctas avs">${Pdt.map(p => `<li class="nuevo"><div class="ctan">
        <b>${esc(p.titulo)}${p.interprete ? ' · ' + esc(p.interprete) : ''}: ${esc(CAMPOS[p.campo] || p.campo)}</b>
        <span>«${esc(p.antes ?? '') || '—'}» → «${esc(p.valor ?? '') || '—'}»</span>
        <span>${esc(p.nombre || p.quien || 'Sin cuenta')} · ${esc(fechaHora(p.fecha))} · ya se ve en la app</span>
        <span class="pdb"><button type="button" data-pb="${esc(p.cancion)}">Ver canción</button><button type="button" class="danger-l" data-dr="${esc(p.id)}">Rechazar</button><button type="button" class="primary" data-da="${esc(p.id)}">Aprobar</button></span></div></li>`).join('')}</ul>` : ''}
      ${Pl.length ? `<h3 class="ctah">Pedidos de cambio de link (${Pl.length})</h3><ul class="ctas avs">${Pl.map(p => pedidoLinkHTML(p, 'rl')).join('')}</ul>` : ''}
      <h3 class="ctah">Cambios sugeridos${Sg.length ? ` (${Sg.length})` : ''}</h3>
      ${Sg.length ? `<ul class="ctas rvl">${Sg.map(g => `<li data-g="${esc(g.id)}" class="nuevo"><div class="ctan">
        <b>${esc(g.titulo)}</b>
        <span>${esc(g.nombre || g.email)}${g.nota ? ': «' + esc(g.nota) + '»' : ''} · ${esc(fechaHora(g.fecha))}</span>
        <details class="rvorig"><summary>Ver qué cambia (en ${esc(g.tono || '')}, el tono del Word)</summary>${difSugerencia(g)}</details>
        ${(cw => cw.length ? `<span class="nw">Ojo, el Word cambia además en: ${esc(cw.join(' '))}</span>` : '')(cambiosAlGuardar(g.lineas))}
        <span class="pdb"><button type="button" data-gv="${esc(g.cancion)}">Ver canción</button><button type="button" class="danger-l" data-gr="${esc(g.id)}">Rechazar</button><button type="button" class="primary" data-ga="${esc(g.id)}">Aceptar</button></span>
        <div class="rva"></div></div></li>`).join('')}</ul>` : '<p class="hint">Sin sugerencias.</p>'}
      <p class="err" id="rve" role="alert"></p>`;
    const err = m => { $('#rve').textContent = m; };
    const carga = id => C.find(x => x.id === id);
    const zona = id => box.querySelector(`li[data-c="${CSS.escape(id)}"] .rva`);
    $$('[data-ver]').forEach(b => b.onclick = () => { const s = songBy(b.dataset.ver); if (s) desdeRev(s.id); if (s) go('#/cancion/' + s.id); else err('Esa canción todavía no está en la lista: actualizá y probá de nuevo.'); });
    $$('[data-cor]').forEach(b => b.onclick = () => {
      const c = carga(b.dataset.cor), d = c.datos || {};
      CORRIGE = { revisa: c.id, datos: { titulo: d.titulo || '', interprete: d.interprete || '', tono: d.tono || '', bpm: d.bpm ? String(d.bpm) : '', link: d.link || '' },
        partes: [], modo: 'm', forma: 'pegar', pegado: c.texto || c.original || '', reconocido: false };
      go('#/ajustes/revisiones/corregir');
    });
    $$('[data-apr]').forEach(b => b.onclick = async () => {
      b.disabled = true; err('');
      try { const r2 = await ds.aprobarCarga(ADMIN.token, b.dataset.apr); actualizarCancion(r2.cancion); toast(r2.word ? 'Aprobada. Word: ' + r2.word : 'Aprobada.'); recargar(); }
      catch (x) { b.disabled = false; if (x.code === 'admin') setAdmin(null); err(x.message); }
    });
    $$('[data-rec]').forEach(b => b.onclick = () => {
      const c = carga(b.dataset.rec), a = zona(c.id);
      a.innerHTML = `<div class="askf confirm peligro" role="dialog" aria-label="Rechazar"><p class="cq">¿Rechazar “${esc(c.titulo)}”? Deja de verse en la app. ¿Por qué? (opcional; lo ve quien la cargó)</p>
        <textarea id="rvm" rows="2" maxlength="300" placeholder="Por ejemplo: ya estaba cargada"></textarea>
        <div class="cbtn"><button type="button" class="neutro" id="n">Cancelar</button><button type="button" class="danger" id="y">Rechazar</button></div></div>`;
      abrirAviso(a); $('#rvm').focus();
      a.querySelector('#n').onclick = () => cerrarAviso(a);
      a.querySelector('#y').onclick = async e => {
        e.target.disabled = true;
        try { await ds.rechazarCarga(ADMIN.token, c.id, $('#rvm').value); SONGS = SONGS.filter(x => x.id !== c.id); armarGrupos(); ds.refresh && ds.refresh().catch(() => {}); toast('Rechazada.'); recargar(); }
        catch (x) { e.target.disabled = false; if (x.code === 'admin') setAdmin(null); err(x.message); }
      };
    });
    // Datos cargados por un Usuario (05-12-2026): Aprobar → van a la planilla; Rechazar → se borran de la app.
    $$('[data-da],[data-dr]').forEach(b => b.onclick = async () => { const acepta = !!b.dataset.da; b.disabled = true;
      try { const x = await ds.resolverPedidoDato(ADMIN.token, b.dataset.da || b.dataset.dr, acepta);
        if (x && x.cancion) { const s = songBy(x.cancion.id); if (s) { const nuevo = { interprete: x.cancion.interprete, tonoOriginal: x.cancion.tonoOriginal, bpm: x.cancion.bpm, link: x.cancion.link, spotify: x.cancion.spotify, linkDe: x.cancion.linkDe, datosCambios: x.cancion.datosCambios };
          Object.assign(s, nuevo); recordarDatos(s.id, nuevo); armarGrupos(); } }
        toast(acepta ? 'Dato aprobado.' : 'Dato rechazado: se borró de la app.'); recargar(); }
      catch (x) { b.disabled = false; err(x.message); } });
    $$('[data-pd]').forEach(b => b.onclick = async () => { b.disabled = true;
      try { await ds.descartarPedido(ADMIN.token, b.dataset.pd); recargar(); } catch (x) { b.disabled = false; err(x.message); } });
    $$('[data-pb]').forEach(b => b.onclick = () => { const s = songBy(b.dataset.pb); if (s) { desdeRev(s.id); go('#/cancion/' + s.id); } else err('Esa canción ya no está.'); });
    activarPedidosLink(box, 'rl', Pl, recargar, err);
    // Cambios sugeridos (v143): Aceptar los guarda en el Word como si los hubiera hecho quien acepta.
    $$('[data-gv]').forEach(b => b.onclick = () => { const s = songBy(b.dataset.gv); if (s) { desdeRev(s.id); go('#/cancion/' + s.id); } else err('Esa canción ya no está.'); });
    $$('[data-ga]').forEach(b => b.onclick = async () => {
      b.disabled = true; b.textContent = 'Guardando…'; err('');
      try { const r2 = await ds.resolverSugerencia(ADMIN.token, b.dataset.ga, true); actualizarCancion(r2.cancion); toast('Guardado en el Word.'); recargar(); }
      catch (x) { b.disabled = false; b.textContent = 'Aceptar'; if (x.code === 'admin') setAdmin(null); err(x.message); }
    });
    $$('[data-gr]').forEach(b => b.onclick = () => {
      const g = Sg.find(x => x.id === b.dataset.gr), a = box.querySelector(`li[data-g="${CSS.escape(g.id)}"] .rva`);
      a.innerHTML = `<div class="askf confirm peligro" role="dialog" aria-label="Rechazar"><p class="cq">¿Rechazar el cambio sugerido a “${esc(g.titulo)}”? La canción queda como está.</p>
        <div class="cbtn"><button type="button" class="neutro" id="n">Cancelar</button><button type="button" class="danger" id="y">Rechazar</button></div></div>`;
      abrirAviso(a);
      a.querySelector('#n').onclick = () => cerrarAviso(a);
      a.querySelector('#y').onclick = async e => { e.target.disabled = true;
        try { await ds.resolverSugerencia(ADMIN.token, g.id, false); toast('Sugerencia rechazada.'); recargar(); }
        catch (x) { e.target.disabled = false; if (x.code === 'admin') setAdmin(null); err(x.message); } };
    });
  };
  const recargar = () => ds.revisiones(ADMIN.token).then(r => { if (document.body.dataset.screen === 'revisiones') pintar(r); })
    .catch(x => { if (x.code === 'admin') setAdmin(null); box.innerHTML = `<p class="err">${esc(x.message)}</p>`; });
  recargar();
}
/** Qué cambia una sugerencia: el texto de la canción (como en el Word) renglón por renglón; lo quitado tachado, lo nuevo resaltado. */
function difSugerencia(g) {
  const id = x => x, txt = L => lineasATexto(L || [], id, id).split('\n');
  const A = txt(g.actuales), B = txt(g.lineas), n = A.length, m = B.length;
  if (n * m > 400000) return `<pre>${esc(B.join('\n'))}</pre>`;
  const D = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) D[i][j] = A[i] === B[j] ? D[i + 1][j + 1] + 1 : Math.max(D[i + 1][j], D[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) { out.push(['', A[i]]); i++; j++; }
    else if (j < m && (i >= n || D[i][j + 1] >= D[i + 1][j])) out.push(['+', B[j++]]);
    else out.push(['-', A[i++]]);
  }
  // Solo los cambios, con 2 renglones alrededor.
  const ver = out.map((x, k) => out.slice(Math.max(0, k - 2), k + 3).some(y => y[0]));
  let html = '', salto = false;
  out.forEach((x, k) => { if (!ver[k]) { if (!salto) html += '<span class="dfs">…</span>\n'; salto = true; return; } salto = false;
    html += x[0] === '+' ? `<ins>${esc(x[1]) || ' '}</ins>\n` : x[0] === '-' ? `<del>${esc(x[1]) || ' '}</del>\n` : esc(x[1]) + '\n'; });
  return `<pre class="dif">${html}</pre>`;
}
/** Canción aprobada o corregida: reemplaza a la de la lista (sin la marca "Nueva"). */
function actualizarCancion(c) {
  if (!c) return;
  aplicar([...SONGS.filter(s => s.id !== c.id), c], REG, SES, PERS);
  ds.refresh && ds.refresh().catch(() => {});
}
// "Mis canciones cargadas" (Usuario, en Ajustes → Cuenta): estado de cada una y, si la rechazaron, el motivo.
const ESTADO_MIA = { publicada: 'Sin revisar', 'solo-letra': 'Sin revisar (solo la letra)', guardada: 'No publicada: la va a revisar un administrador', aprobada: 'Aprobada', rechazada: 'Rechazada' };
// Pedidos de cambio sobre los links que cargó esta cuenta (v127). Solo aparece si hay alguno.
const pedidoLinkHTML = (p, attr) => `<li class="nuevo"><div class="ctan">
  <b>${esc(p.nombre || p.quien || 'Alguien')} pide ${p.valor ? 'cambiar' : 'quitar'} el link de ${esc(CAMPOS[p.campo] || p.campo)} de ${esc(p.titulo)}${p.interprete ? ' · ' + esc(p.interprete) : ''}</b>
  ${p.valor ? `<span>Nuevo: <a href="${esc(p.valor)}" target="_blank" rel="noopener noreferrer">${esc(p.valor.replace(/^https?:\/\/(www\.)?/, ''))}</a></span>` : ''}
  <span>${p.motivo ? '«' + esc(p.motivo) + '» · ' : ''}${esc(fechaHora(p.fecha))}</span>
  <span class="pdb"><button type="button" data-${attr}b="${esc(p.cancion)}">Ver canción</button><button type="button" data-${attr}d="${esc(p.id)}">Descartar</button><button type="button" class="primary" data-${attr}a="${esc(p.id)}">Aceptar</button></span></div></li>`;
function activarPedidosLink(root, attr, L, recargar, err) {
  const resolver = async (b, acepta) => { b.disabled = true;
    try { const r = await ds.resolverPedidoLink(ADMIN.token, b.dataset[attr + (acepta ? 'a' : 'd')], acepta);
      if (r && r.cancion) { const s = songBy(r.cancion.id); if (s) Object.assign(s, { link: r.cancion.link, spotify: r.cancion.spotify, linkDe: r.cancion.linkDe, datosCambios: r.cancion.datosCambios }); }
      toast(acepta ? 'Link cambiado.' : 'Pedido descartado.'); recargar(); }
    catch (x) { b.disabled = false; err(x.message); } };
  root.querySelectorAll(`[data-${attr}a]`).forEach(b => b.onclick = () => resolver(b, true));
  root.querySelectorAll(`[data-${attr}d]`).forEach(b => b.onclick = () => resolver(b, false));
  root.querySelectorAll(`[data-${attr}b]`).forEach(b => b.onclick = () => { const s = songBy(b.dataset[attr + 'b']); if (s) go('#/cancion/' + s.id); else err('Esa canción ya no está.'); });
}
function misPedidosLinkUI() {
  const box = $('#mpl'); if (!box || !ds.misPedidosLink) return;
  const recargar = () => ds.misPedidosLink(ADMIN.token).then(L => {
    box.innerHTML = L.length ? `<h3 class="ctah">Pedidos sobre tus links (${L.length})</h3><ul class="ctas avs">${L.map(p => pedidoLinkHTML(p, 'ml')).join('')}</ul><p class="err" id="mle" role="alert"></p>` : '';
    activarPedidosLink(box, 'ml', L, recargar, m => { const e = $('#mle'); if (e) e.textContent = m; });
  }).catch(() => { box.innerHTML = ''; });
  recargar();
}
function misCargasUI() {
  const box = $('#mcs'); if (!box || !ds.misCargasDetalle) return;
  ds.misCargasDetalle(ADMIN.token).then(L => {
    box.innerHTML = L.length ? `<ul class="ctas">${L.map(c => `<li><div class="ctan"><b>${esc(c.titulo)}</b>
      <span>${esc(ESTADO_MIA[c.estado] || c.estado)}${c.estado === 'rechazada' && c.rechazo ? ': «' + esc(c.rechazo) + '»' : ''} · ${esc(fechaHora(c.fecha))}</span></div></li>`).join('')}</ul>`
      : '<p class="hint">Todavía no cargaste canciones.</p>';
  }).catch(x => { box.innerHTML = `<p class="err">${esc(x.message)}</p>`; });
}

// ---------- Avisos (solo Dueño, SPEC §13.5, fase 3) ----------
// Lo que hicieron los Administradores y el Dueño tiene que saber (hoy: cambiar un dato de canción que ya tenía valor).
const CAMPO_AVISO = { interprete: 'el intérprete', tonoOriginal: 'el tono original', bpm: 'el BPM', link: 'el link de YouTube', spotify: 'el link de Spotify' };
function avisosDuenio() {
  const box = $('#avs'); if (!box) return;
  const pintar = L => {
    const nuevos = L.filter(a => !a.leido).length;
    $('#avh').textContent = nuevos ? `Avisos (${nuevos} nuevo${nuevos > 1 ? 's' : ''})` : 'Avisos';
    if (!L.length) { box.innerHTML = '<p class="hint">Sin avisos.</p>'; return; }
    box.innerHTML = `<ul class="ctas avs">${L.slice(0, 30).map(a => `<li class="${a.leido ? '' : 'nuevo'}"><div class="ctan">
      ${a.que === 'letra' ? `<b>${esc(a.quien)} cambió la letra y los acordes de ${esc(a.titulo || a.cancion)}</b>
      <span>Guardado en el Word · ${esc(fechaHora(a.fecha))}</span>` : a.que === 'nombre' ? `<b>${esc(a.quien)} cambió el nombre: ${esc(a.titulo || a.cancion)}</b>
      <span>Guardado en el Word · ${esc(fechaHora(a.fecha))}</span>` : a.que === 'planilla' ? `<b>No se pudo escribir en la planilla: ${esc(a.titulo || a.cancion)}</b>
      <span>${esc((a.campos || []).map(c => CAMPO_AVISO[c] || c).join(', '))} · quedó guardado en la app · ${esc(a.error || '')} · ${esc(fechaHora(a.fecha))}</span>` : a.que === 'borro' ? `<b>${esc(a.quien)} borró ${esc(a.titulo || a.cancion)}${a.interprete ? ' · ' + esc(a.interprete) : ''}</b>
      <span>${esc(fechaHora(a.fecha))}</span>` : `<b>${esc(a.quien)} cambió ${esc(CAMPO_AVISO[a.campo] || a.campo)} de ${esc(a.titulo || a.cancion)}</b>
      <span>«${esc(a.antes ?? '') || '—'}» → «${esc(a.despues ?? '') || '—'}» · ${esc(fechaHora(a.fecha))}</span>`}</div></li>`).join('')}</ul>
      ${nuevos ? '<button type="button" id="avl">Marcar como leídos</button>' : ''}<p class="err" id="ave" role="alert"></p>`;
    const b = $('#avl');
    if (b) b.onclick = async () => { b.disabled = true;
      try { pintar(await ds.avisosLeidos(ADMIN.token)); } catch (x) { b.disabled = false; $('#ave').textContent = x.message; } };
  };
  ds.avisos(ADMIN.token).then(pintar).catch(x => { box.innerHTML = `<p class="err">${esc(x.message)}</p>`; });
}

// ---------- Cuentas (solo Dueño, SPEC §13.5, fase 2) ----------
// Cada cuenta que inició sesión: nombre, mail, canciones cargadas y la marca de Administrador (el Dueño no se toca).
function cuentasDuenio() {
  const box = $('#ctas'); if (!box) return;
  let pintar = L => {
    box.innerHTML = `<ul class="ctas">${L.map(c => `<li><div class="ctan"><b>${esc(c.nombre || c.email)}</b>${c.nombre ? `<span>${esc(c.email)}</span>` : ''}
      <span>${c.cargadas === 1 ? '1 canción cargada' : (c.cargadas || 0) + ' canciones cargadas'}</span></div>
      ${c.rol === 'duenio' ? '<span class="ctar">Dueño</span>' : `<label class="ctar"><input type="checkbox" data-cta="${esc(c.email)}"${c.rol === 'admin' ? ' checked' : ''}> Administrador</label>`}</li>`).join('')}</ul>
      <p class="err" id="ctae" role="alert"></p>`;
    $$('[data-cta]').forEach(i => i.onchange = async () => {
      $$('[data-cta]').forEach(x => x.disabled = true); $('#ctae').textContent = '';
      try { pintar(await ds.nombrarAdmin(ADMIN.token, i.dataset.cta, i.checked)); listo(); }
      catch (x) { i.checked = !i.checked; $$('[data-cta]').forEach(x => x.disabled = false); $('#ctae').textContent = x.message; }
    });
  };
  // Rapidez: se muestra al instante la última lista guardada en el teléfono y se pide la nueva por detrás.
  const K = 'cancionero.cuentas', guardar = L => { try { localStorage.setItem(K, JSON.stringify(L)); } catch (e) {} return L; };
  let viejo = null; try { viejo = JSON.parse(localStorage.getItem(K)); } catch (e) {}
  if (Array.isArray(viejo)) pintar(viejo);
  const pintar0 = pintar; pintar = L => pintar0(guardar(L));
  ds.cuentas(ADMIN.token).then(L => { if ($('#ctas') && !$$('[data-cta]').some(i => i.disabled)) pintar(L); })
    .catch(x => { if (!viejo) box.innerHTML = `<p class="err">${esc(x.message)}</p>`; });
}

// ---------- Cargar canción: armador por partes (SPEC §13.2, fase 4) ----------
// Con sesión de Google. Cada parte se pega como en los Word (acordes arriba de la letra) y se convierte con las mismas
// reglas que el editor de partes (textoALineas). "Repetir parte" agrega solo el título ([Coro] x2), que en la app
// muestra el contenido de la primera parte con ese nombre. Vista previa en vivo con la pantalla real (hojaHTML).
// El borrador queda en este teléfono (localStorage) hasta publicarlo o borrarlo. Publicar (fase 6): ver textoCanonico.
const CARGA_KEY = 'cancionero.carga';
const TIPOS_PARTE = ['Intro', 'Estrofa', 'Precoro', 'Coro', 'Puente', 'Inter', 'Final'];
// Lo último que sacó el limpiador al reconocer ("Saqué N renglones") y el capo, si la página lo traía.
let QUITADO = [], CAPO = null;
const cargaNueva = () => ({ datos: { titulo: '', interprete: '', tono: '', bpm: '', link: '' }, partes: [], modo: 'm', forma: 'pegar', pegado: '', reconocido: false });
let BORRADOR = null;
const leerCarga = () => { if (CORRIGE) return CORRIGE; if (BORRADOR) return BORRADOR; try { BORRADOR = JSON.parse(localStorage.getItem(CARGA_KEY)); } catch (e) {} if (!BORRADOR || !Array.isArray(BORRADOR.partes)) BORRADOR = cargaNueva(); return BORRADOR; };
const guardarCarga = () => { if (CORRIGE && location.hash.includes('/corregir')) return; try { localStorage.setItem(CARGA_KEY, JSON.stringify(BORRADOR)); } catch (e) {} };
const idParte = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

/** Nombre de cada parte: numeración automática por tipo (Estrofa 1, Estrofa 2) si hay más de una; las repetidas, el de su original. */
function nombresPartes(L) {
  const cuenta = {}, n = {}, out = {};
  L.forEach(p => { if (!p.de) cuenta[p.tipo] = (cuenta[p.tipo] || 0) + 1; });
  L.forEach(p => { if (p.de) return;
    const base = p.tipo === 'Otro' ? (p.nombre || '').trim() || 'Otro' : p.tipo === 'Interludio' ? 'Inter' : p.tipo;   // borradores de antes de la v115
    n[p.tipo] = (n[p.tipo] || 0) + 1;
    out[p.id] = p.tipo !== 'Otro' && cuenta[p.tipo] > 1 ? base + ' ' + n[p.tipo] : base; });
  L.forEach(p => { if (p.de) out[p.id] = out[p.de] || '(parte borrada)'; });
  return out;
}

/** Canción armada (mismo formato que las importadas) y avisos de lo que no se pudo leer. */
function armarCancion(C) {
  const nom = nombresPartes(C.partes), lineas = [], avisos = [];
  const tono0 = C.datos.tono.trim() || tonoSugerido(C) || 'C';
  // Tono de cada parte (canción que modula): el detectado, corrido si el Tono escrito es otro. Una repetición va en el
  // tono de su original. Con más de un tono la canción es Modulante y el título que cambia muestra "↑ Eb (+½)".
  const sg = tonoSugerido(C, true), dif = sg ? intervalo(sg.tono, tono0) : 0, tp = {};
  C.partes.filter(p => !p.de).forEach((p, k) => { tp[p.id] = sg && sg.porParte[k] ? tonoMas(sg.porParte[k], dif) : tono0; });
  const tonos = [...new Set(C.partes.map(p => tp[p.de || p.id]).filter(Boolean))];
  C.partes.forEach(p => {
    const v = nom[p.id] + (p.rep > 1 ? ' x' + p.rep : '');
    lineas.push({ t: 'blank' }, { t: 'sec', v, tono: tp[p.de || p.id] || tono0 }, { t: 'blank' });
    if (p.de) return;
    const r = textoALineas(juntarAcordes(p.texto), c => c, l => l, false);
    r.avisos.forEach(a => avisos.push(nom[p.id] + ': ' + a));
    r.lineas.forEach(l => lineas.push(l));
  });
  return { song: { id: 'vista-carga', titulo: C.datos.titulo.trim() || 'Canción nueva', interprete: C.datos.interprete.trim(), tono: tono0,
    tonoOriginal: C.datos.tono.trim(), bpm: +C.datos.bpm || null, lineas, tonos: tonos.length ? tonos : [tono0], modulante: tonos.length > 1 }, avisos };
}

/**
 * Texto con el formato de los Word (SPEC §6): "Título [Tono]", cada parte con su título entre corchetes ("[Coro] x2")
 * y los acordes arriba de la letra. Es lo que se publica: el motor lo convierte con el mismo conversor que los Word,
 * y en la fase 8 es el contenido del Word al aprobar. Las partes repetidas van solo con su título.
 */
function textoCanonico(C) {
  const nom = nombresPartes(C.partes), d = C.datos, t0 = d.tono.trim() || tonoSugerido(C);
  // Si modula, la secuencia en el título como en los Word ("[D - Eb]"): el motor la usa para marcar el tono de cada
  // parte y la canción como Modulante. Con un Tono escrito distinto, la secuencia se corre igual.
  const sg = tonoSugerido(C, true), dif = sg && t0 ? intervalo(sg.tono, t0) : 0;
  const tono = sg && sg.secuencia.length > 1 ? sg.secuencia.map(k => tonoMas(k, dif)).join(' - ') : t0;
  const out = [(d.titulo.trim() || 'Canción nueva') + (tono ? ' [' + tono + ']' : '')];
  C.partes.forEach(p => {
    out.push('', '[' + nom[p.id] + ']' + (p.rep > 1 ? ' x' + p.rep : ''));
    if (!p.de) { const t = juntarAcordes(p.texto).replace(/\r/g, '').replace(/^\s*\n|\s+$/g, ''); if (t) out.push(t); }
  });
  return out.join('\n');
}

/**
 * Pasa los renglones de acordes de un texto pegado de un tono a otro ("D" → "Eb"), sin mover los acordes de su sílaba:
 * si un acorde queda más largo, se come espacios de los que lo siguen; si queda más corto, se rellena.
 */
function transponerTexto(texto, de, a) {
  const sh = intervalo(de, a); if (!sh) return texto;
  const T = transposer({ tono: de, tonos: [de], lineas: [] }, sh, 0);
  return String(texto || '').split('\n').map(l => chordy(l) ? T.line(l, true) : l).join('\n');
}
/** Tonos equivalentes para el aviso: el mismo, o el relativo (G y Em comparten acordes: el detector suele confundirlos). */
function mismoTonoOrelativo(a, b) {
  const pc = t => { const m = /^([A-G][#b]?)(m?)/.exec(String(t || '').trim()); return m ? { i: (intervalo('C', m[1]) + 12) % 12, m: !!m[2] } : null; };
  const x = pc(a), y = pc(b); if (!x || !y) return true;
  const mayor = t => t.m ? (t.i + 3) % 12 : t.i;
  return mayor(x) === mayor(y);
}

/** Tono sugerido por todos los acordes (sugerirTono en js/music.js, el puntaje del motor): "G", o "G → A" si modula. */
function tonoSugerido(C, todo) {
  const ac = L => L.map(l => l.t === 'pair' ? l.segs.map(x => x[0]).filter(Boolean).join(' ') : l.t === 'ch' ? l.v : '').join(' ');
  const r = sugerirTono(C.partes.filter(p => !p.de).map(p => ac(textoALineas(p.texto || '', c => c, l => l, false).lineas)));
  if (!r) return todo ? null : '';
  return todo ? r : r.tono;
}

function cargar() {
  setTabs(null); document.body.dataset.screen = 'cargar';
  // Modo demo (prueba-cargar): se puede pegar y ver cómo queda; Publicar no manda nada.
  if (ADMIN && ADMIN.exp * 1000 < Date.now() + 60000) setAdmin(null);
  if (!ADMIN && !DEMO) {
    app.innerHTML = `${back()}<h2 class="title">Cargar canción</h2><section class="adm"><p class="hint">Para cargar una canción, iniciá sesión con tu cuenta de Google.</p>${GLOG_HTML}</section>`;
    if (!CONFIG.googleClientId) { $('#er').textContent = 'El ingreso con Google todavía no está configurado.'; return; }
    botonGoogle(() => { pedirRol().catch(() => {}); cargar(); });
    return;
  }
  const rev = /corregir/.test(location.hash) && CORRIGE;
  if (!rev) CORRIGE = null;
  const C = leerCarga(), d = C.datos;
  app.innerHTML = `${back()}<h2 class="title">${rev ? 'Corregir canción cargada' : 'Cargar canción'}</h2>
    ${rev ? '<p class="hint">Corregí lo que haga falta y tocá “Guardar y aprobar”. No cambia nada hasta entonces.</p>' : '<p class="cgintro">Cargala con ganas y sin apuro: revisá que la letra, los acordes y las partes queden bien antes de publicar. Una canción bien cargada le ahorra trabajo a todo el equipo y es parte del crecimiento del ministerio.</p>'}
    <form class="form cgdat" id="cgf" novalidate autocomplete="off">
      <label>Nombre<input id="cg-titulo" value="${esc(d.titulo)}" maxlength="120"></label>
      <p class="hint cgver" id="cg-ver" role="status" hidden></p>
      <label>Intérprete<input id="cg-interprete" value="${esc(d.interprete)}" maxlength="80"></label>
      <div class="cgfila"><label>Tono<input id="cg-tono" value="${esc(d.tono)}" maxlength="12" autocapitalize="sentences" autocorrect="off" spellcheck="false"></label>
        <label>BPM<input id="cg-bpm" value="${esc(d.bpm)}" inputmode="numeric" maxlength="3"></label></div>
      <p class="hint" id="cg-sug"></p>
      <label>Link (YouTube o Spotify)<input id="cg-link" value="${esc(d.link)}" type="url" inputmode="url"></label>
      <p class="hint">Todo opcional.</p>
    </form>
    <div class="seg cgforma" role="radiogroup" aria-label="Cómo cargarla">${[['pegar', 'Pegar todo'], ['armar', 'Armar por partes']].map(([v, t]) => `<button type="button" role="radio" data-forma="${v}" aria-checked="${(C.forma || 'pegar') === v}">${t}</button>`).join('')}</div>
    <div id="cg-pegar"${(C.forma || 'pegar') === 'pegar' ? '' : ' hidden'}>
      <p class="hint">Pegá la canción entera, con los títulos de las partes ([Coro], Estrofa 1:, CORO…) y los acordes arriba de la letra. Si el primer renglón es “Título [Tono]”, se usa como nombre y tono. También podés pegarla tal como la copiás de La Cuerda, Cifra Club o Ultimate Guitar: se limpia sola.</p>
      <div id="cg-comp" role="status"></div>
      ${navigator.clipboard && navigator.clipboard.readText ? '<button type="button" id="cg-pegarbtn">Pegar</button>' : ''}
      <textarea class="actx cgtodo" id="cg-todo" rows="12" wrap="off" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" aria-label="Canción entera" placeholder="Pegá acá la canción">${esc(C.pegado || '')}</textarea>
      <button type="button" class="primary" id="cg-rec">Ver cómo queda</button>
      <div id="cg-res" role="status"></div>
    </div>
    <div id="cg-armar"${(C.forma || 'pegar') === 'armar' ? '' : ' hidden'}>
    <h3 class="cgh">Partes</h3>
    <ol class="cgpartes" id="cg-partes"></ol>
    <div class="cgadd" id="cg-add">${TIPOS_PARTE.map(t => `<button type="button" data-tipo="${t}">+ ${t}</button>`).join('')}<button type="button" data-tipo="Otro">+ Otro…</button><button type="button" id="cg-rep">Repetir parte</button></div>
    <div class="cgrepl" id="cg-repl" hidden></div>
    </div>
    <h3 class="cgh">Vista previa</h3>
    <div class="seg" role="radiogroup" aria-label="Vista previa">${[['m', 'Músico'], ['c', 'Cantante']].map(([v, t]) => `<button type="button" role="radio" data-cgm="${v}" aria-checked="${C.modo === v}">${t}</button>`).join('')}</div>
    <div class="cgpv" id="cg-pv"></div>
    <details class="cgav" id="cg-avd" hidden><summary id="cg-avs"></summary><ul class="acav" id="cg-av"></ul></details>
    <div class="cgfin"><button type="button" class="primary" id="cg-pub">${rev ? 'Guardar y aprobar' : 'Publicar'}</button>
      ${rev ? '' : `<p class="hint">Se ve al instante en la app con la marca “Nueva · sin revisar”, hasta que la revise un administrador. Mientras no la publiques, queda guardada en este teléfono.</p>`}
      <div id="cg-pres" role="status"></div>
      ${rev ? '' : '<div class="cgfinb"><button type="button" class="cgborrar" id="cg-del">Empezar de nuevo</button><button type="button" class="cgborrar" id="cg-can">Cancelar</button></div>'}</div>`;

  const datos = () => { ['titulo', 'interprete', 'tono', 'bpm', 'link'].forEach(k => { d[k] = $('#cg-' + k).value; }); };
  // Nombre que ya existe: "¿Es otra versión?" (regla de versiones, SPEC §0: versión distinta solo con otro intérprete o
  // una variante con nombre en el título).
  const versiones = () => {
    const t = norm(d.titulo.trim()), v = $('#cg-ver');
    const hay = t ? SONGS.filter(s => norm(s.titulo) === t && s.id !== C.revisa) : [];   // al corregir una carga, no cuenta ella misma
    if (!hay.length) { v.hidden = true; return; }
    const ints = [...new Set(hay.map(s => s.interprete).filter(Boolean))];
    v.innerHTML = `Ya hay una canción “${esc(hay[0].titulo)}”${ints.length ? ` (${esc(ints.join(', '))})` : ''}. ¿Es otra versión? Si es así, completá el intérprete o poné la variante en el nombre (por ejemplo “(Simple)”).`;
    v.hidden = false;
  };
  let tPv = 0;
  const previa = () => { clearTimeout(tPv); tPv = setTimeout(pintarPrevia, 250); };
  const pintarPrevia = () => {
    const sug = tonoSugerido(C, true);
    $('#cg-sug').textContent = sug ? `Tono sugerido por los acordes: ${sug.secuencia.join(' → ')}${d.tono.trim() ? '' : ' (se usa mientras no completes el Tono)'}.` : '';
    const pv = $('#cg-pv'), av = $('#cg-av');
    if (!C.partes.length) { pv.innerHTML = '<p class="hint">Agregá una parte para ver cómo queda.</p>'; av.innerHTML = ''; $('#cg-avd').hidden = true; return; }
    const { song, avisos } = armarCancion(C);
    const [s] = prepare([song]); s._b = null;
    const k = VISTA_SONGS.findIndex(x => x.id === s.id); if (k >= 0) VISTA_SONGS[k] = s; else VISTA_SONGS.push(s);
    const box = document.createElement('div');
    box.innerHTML = hojaHTML({ song: s, mode: C.modo, shift: 0, ctx: null }, '').html;
    const L = box.querySelector('.lines');
    pv.innerHTML = `<div class="cgpvh"><b>${esc(s.titulo)}</b><span>${esc([s.interprete, 'Tono ' + s.tono, s.bpm ? s.bpm + ' BPM' : ''].filter(Boolean).join(' · '))}</span></div>`;
    if (L) { pv.append(L); L.querySelectorAll('button').forEach(b => b.setAttribute('tabindex', '-1')); L.inert = true;
      // Mismo ajuste que la hoja de verdad (tamaño que entra, acordes que no chocan); otra vez al llegar la fuente de acordes.
      const ajustar = () => { if (L.isConnected) (C.modo === 'm' ? fitSheet : fitSinger)(L); };
      ajustar(); document.fonts?.ready.then(ajustar); }
    // Lo que no se pudo leer: debajo de la vista previa y cerrado (se ve en la vista previa; el detalle es opcional).
    av.innerHTML = avisos.map(a => `<li>${esc(a)}</li>`).join('');
    $('#cg-avd').hidden = !avisos.length;
    $('#cg-avs').textContent = avisos.length === 1 ? '1 renglón no se pudo leer del todo' : avisos.length + ' renglones no se pudieron leer del todo';
  };
  const cambio = () => { guardarCarga(); previa(); };

  const pintarPartes = () => {
    const nom = nombresPartes(C.partes), ol = $('#cg-partes');
    ol.innerHTML = C.partes.map((p, k) => `<li class="cgparte" data-k="${k}">
      <div class="cgph"><span class="cgasa" tabindex="0" role="button" aria-label="Mover ${esc(nom[p.id])} (flechas o arrastrar)" title="Arrastrar para mover">⋮⋮</span>
        ${p.tipo === 'Otro' && !p.de ? `<input class="cgnom" data-nom="${k}" value="${esc(p.nombre || '')}" placeholder="Nombre de la parte" aria-label="Nombre de la parte" maxlength="40">` : `<b>${esc(nom[p.id])}</b>${p.de ? '<span class="cgrep">repetida</span>' : ''}`}
        <label class="cgx" title="Veces seguidas">x<input data-rep="${k}" value="${p.rep || 1}" inputmode="numeric" maxlength="2" aria-label="Veces seguidas"></label>
        <button type="button" class="cgdel" data-del="${k}" aria-label="Quitar ${esc(nom[p.id])}">✕</button></div>
      ${p.de ? `<p class="hint">Repite “${esc(nom[p.de])}” sin volver a pegarla.</p>` : `<textarea class="actx" data-tx="${k}" rows="${Math.min(14, Math.max(4, (p.texto || '').split('\n').length + 1))}" wrap="off" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" placeholder="Pegá la parte: acordes arriba de la letra, como en el Word" aria-label="Letra y acordes de ${esc(nom[p.id])}">${esc(p.texto || '')}</textarea>`}</li>`).join('');
    $$('[data-tx]').forEach(t => t.oninput = () => { C.partes[+t.dataset.tx].texto = t.value; t.rows = Math.min(14, Math.max(4, t.value.split('\n').length + 1)); cambio(); });
    $$('[data-nom]').forEach(t => t.oninput = () => { C.partes[+t.dataset.nom].nombre = t.value; cambio(); });
    // Veces seguidas, a mano (1 a 99): vacío mientras se escribe cuenta como 1; al salir del campo se corrige lo que se ve.
    $$('[data-rep]').forEach(s => {
      s.oninput = () => { s.value = s.value.replace(/\D/g, '').slice(0, 2); C.partes[+s.dataset.rep].rep = Math.max(1, +s.value || 1); cambio(); };
      s.onblur = () => { s.value = C.partes[+s.dataset.rep].rep; };
      s.onfocus = () => s.select();
    });
    $$('[data-del]').forEach(b => b.onclick = () => {
      const p = C.partes[+b.dataset.del];
      C.partes = C.partes.filter(x => x !== p && x.de !== p.id);   // con la parte se van sus repeticiones
      pintarPartes(); cambio();
    });
    const lis = $$('.cgparte');
    arrastrar(ol, lis.map(li => [li]), lis.map(li => li.querySelector('.cgasa')), (de, a) => {
      const [p] = C.partes.splice(de, 1); C.partes.splice(a, 0, p); pintarPartes(); cambio();
      $$('.cgasa')[a]?.focus({ preventScroll: true });
    });
  };
  const agregar = p => {
    C.partes.push(Object.assign({ id: idParte(), rep: 1 }, p)); pintarPartes(); cambio();
    const li = $$('.cgparte').pop(); (li.querySelector('textarea, input') || li).focus({ preventScroll: true });
    li.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'auto' : 'smooth' });
  };
  $$('[data-tipo]').forEach(b => b.onclick = () => agregar({ tipo: b.dataset.tipo, texto: '', nombre: '' }));
  $('#cg-rep').onclick = () => {
    const box = $('#cg-repl'), orig = C.partes.filter(p => !p.de), nom = nombresPartes(C.partes);
    if (!box.hidden) { box.hidden = true; return; }
    box.innerHTML = orig.length ? `<p class="hint">¿Qué parte se repite?</p>${orig.map(p => `<button type="button" data-de="${p.id}">${esc(nom[p.id])}</button>`).join('')}`
      : '<p class="hint">Primero agregá una parte.</p>';
    box.hidden = false;
    box.querySelectorAll('[data-de]').forEach(b => b.onclick = () => { const o = C.partes.find(x => x.id === b.dataset.de); box.hidden = true;
      agregar({ tipo: o.tipo, nombre: o.nombre, de: o.id }); });
  };
  $$('#cgf input').forEach(i => i.oninput = () => { datos(); versiones(); cambio(); });
  // Tono: la primera letra en mayúscula y el resto como se escriba ("eb" → "Eb", "f#m" → "F#m"); el teclado del
  // teléfono arranca en mayúscula y sigue en minúscula (autocapitalize="sentences").
  $('#cg-tono').addEventListener('input', e => { const t = e.target, v = t.value, n = v.charAt(0).toUpperCase() + v.slice(1);
    if (n !== v) { const p = t.selectionStart; t.value = n; t.setSelectionRange(p, p); datos(); } }, true);
  $$('[data-cgm]').forEach(b => b.onclick = () => { C.modo = b.dataset.cgm; $$('[data-cgm]').forEach(x => x.setAttribute('aria-checked', String(x === b))); cambio(); });
  if ($('#cg-del')) $('#cg-del').onclick = () => {
    const a = document.createElement('div'); a.className = 'cgask'; $('.cgfin').append(a);
    a.innerHTML = confirmHTML('¿Borrar todo lo que armaste y empezar de nuevo?', 'Sí, borrar', true); abrirAviso(a);
    a.querySelector('#y').onclick = () => { BORRADOR = cargaNueva(); guardarCarga(); cargar(); };
    a.querySelector('#n').onclick = () => cerrarAviso(a);
  };
  // Cancelar (v132, pedido por Lautaro): borra todo lo armado y cierra la pantalla (volver atrás, en cambio, lo guarda).
  if ($('#cg-can')) $('#cg-can').onclick = () => {
    datos(); const b = BORRADOR || {};   // sin nada escrito, cierra sin preguntar (v133)
    const vacio = !Object.values(b.datos || {}).some(v => String(v || '').trim()) && !(b.partes || []).length && !String(b.pegado || '').trim();
    if (vacio) { BORRADOR = cargaNueva(); guardarCarga(); go('#/canciones'); return; }
    const a = document.createElement('div'); a.className = 'cgask'; $('.cgfin').append(a);
    a.innerHTML = confirmHTML('¿Cancelar la carga? Se borra todo lo que armaste.', 'Sí, cancelar', true); abrirAviso(a);
    a.querySelector('#y').onclick = () => { BORRADOR = cargaNueva(); guardarCarga(); go('#/canciones'); };
    a.querySelector('#n').onclick = () => cerrarAviso(a);
  };
  // ---- Pegar todo (fase 5): la canción entera → partes del armador (js/pegar.js, mismas reglas de títulos que el motor).
  const forma = f => { C.forma = f; $$('[data-forma]').forEach(x => x.setAttribute('aria-checked', String(x.dataset.forma === f)));
    $('#cg-pegar').hidden = f !== 'pegar'; $('#cg-armar').hidden = f !== 'armar'; guardarCarga(); };
  $$('[data-forma]').forEach(b => b.onclick = () => forma(b.dataset.forma));
  const resumen = () => {
    const nom = nombresPartes(C.partes), res = $('#cg-res');
    if (!C.reconocido || !C.partes.length) { res.innerHTML = ''; return; }
    res.innerHTML = `<p class="hint">Reconocí ${C.partes.length === 1 ? '1 parte' : C.partes.length + ' partes'}: ${C.partes.map(p => esc(nom[p.id] + (p.rep > 1 ? ' x' + p.rep : '') + (p.de ? ' (repetida)' : ''))).join(' · ')}. Abajo, cómo queda.</p>
      ${CAPO ? `<p class="hint">La página decía capo ${CAPO.capo}: pasé los acordes al tono que suena (<b>${esc(CAPO.tono)}</b>). Si cambiás el Tono, al publicar te ofrezco pasarlos.</p>` : ''}
      ${QUITADO.length ? `<details class="cgsaque"><summary>Saqué ${QUITADO.length === 1 ? '1 renglón' : QUITADO.length + ' renglones'} que no eran de la canción (ver)</summary><pre>${esc(QUITADO.join('\n'))}</pre></details>` : ''}
      <button type="button" id="cg-corr">Corregir partes</button>`;
    $('#cg-corr').onclick = () => { forma('armar'); $('#cg-armar').scrollIntoView({ block: 'start', behavior: reduced() ? 'auto' : 'smooth' }); };
  };
  const todo = $('#cg-todo');
  todo.oninput = () => { C.pegado = todo.value; guardarCarga(); };
  // Botón "Pegar" (en iPhone es la forma de traer la canción: Safari no recibe "Compartir"). El navegador pide permiso.
  if ($('#cg-pegarbtn')) $('#cg-pegarbtn').onclick = async () => {
    try { const t = await navigator.clipboard.readText(); if (!t.trim()) return toast('No hay nada copiado.');
      todo.value = C.pegado = t; guardarCarga(); $('#cg-comp').innerHTML = ''; $('#cg-rec').click(); }
    catch (x) { toast('No pude leer lo copiado: mantené apretado el cuadro y elegí Pegar.'); }
  };
  // Lo que llegó por "Compartir" (ver compartido()): si fue solo un link, se pide el texto. Nunca se abre el link.
  if (C.compartido) {
    const { texto, url } = C.compartido, habia = (C.pegado || '').trim() || C.partes.length;
    const poner = () => { delete C.compartido;
      if (texto) { Object.assign(C, cargaNueva(), { pegado: texto }); guardarCarga();
        // Se vuelve a pintar cuando esta pantalla terminó de armarse (si no, sus botones quedan con el cuadro viejo).
        setTimeout(() => { cargar(); setTimeout(() => $('#cg-rec') && $('#cg-rec').click()); }); return; }
      guardarCarga();
      $('#cg-comp').innerHTML = `<p class="hint">Llegó solo el link: <span class="cglink">${esc(url)}</span>. Abrí la canción, copiá el texto (con los acordes) y pegalo acá abajo.</p>`; };
    if (!texto || !habia) poner();
    else {
      const a = document.createElement('div'); a.className = 'cgask'; $('#cg-pegar').prepend(a);
      a.innerHTML = confirmHTML('Llegó una canción compartida. ¿Reemplazar lo que estabas cargando?', 'Sí, reemplazar'); abrirAviso(a);
      a.querySelector('#y').onclick = () => { cerrarAviso(a); poner(); };
      a.querySelector('#n').onclick = () => { cerrarAviso(a); delete C.compartido; guardarCarga(); };
    }
  }
  // Limpieza de lo copiado de La Cuerda, Cifra Club o Ultimate Guitar (js/limpiar.js): queda en el cuadro, y lo que
  // se sacó se puede ver. Con capo, los acordes pasan al tono que suena; si después se cambia el Tono, al publicar se
  // ofrece pasar los acordes a ese tono (como siempre).
  const reconocer = () => {
    const l = limpiarSitio(todo.value);
    let tx = l.texto, tonoSitio = l.tono;
    if (l.capo && l.capo < 12) {
      const forma = l.tono || tonoSugerido({ partes: [{ texto: tx }] });
      if (forma) { tonoSitio = tonoMas(forma, l.capo); tx = transponerTexto(tx, forma, tonoSitio); }
    }
    todo.value = C.pegado = tx;
    const r = partirCancion(tx);
    if (l.interprete && !d.interprete.trim()) { d.interprete = l.interprete; $('#cg-interprete').value = l.interprete; }
    if (l.bpm && !String(d.bpm).trim()) { d.bpm = l.bpm; $('#cg-bpm').value = l.bpm; }
    if (!r.titulo && l.titulo) r.titulo = l.titulo;
    if (!r.tono && tonoSitio) r.tono = tonoSitio;
    QUITADO = l.quitado; CAPO = l.capo && tonoSitio ? { capo: l.capo, tono: tonoSitio } : null;
    if (!r.partes.length) { $('#cg-res').innerHTML = '<p class="err">No hay nada para reconocer: pegá la canción en el cuadro.</p>'; return; }
    const ids = new Map(); r.partes.forEach(p => ids.set(p, idParte()));
    C.partes = r.partes.map(p => ({ id: ids.get(p), tipo: p.tipo, nombre: p.nombre, texto: p.texto, rep: p.rep, ...(p.de ? { de: ids.get(p.de) } : {}) }));
    C.reconocido = true;
    if (r.titulo && !d.titulo.trim()) { d.titulo = r.titulo; $('#cg-titulo').value = r.titulo; versiones(); }
    if (r.tono && !d.tono.trim()) { d.tono = r.tono; $('#cg-tono').value = r.tono; }
    pintarPartes(); cambio(); resumen();
    $('#cg-pv').scrollIntoView({ block: 'start', behavior: reduced() ? 'auto' : 'smooth' });
  };
  // Si ya hay partes armadas, reconocer otra vez las reemplaza: se pregunta antes.
  $('#cg-rec').onclick = () => {
    if (!C.partes.length || !todo.value.trim()) return reconocer();
    const a = document.createElement('div'); a.className = 'cgask'; $('#cg-pegar').append(a);
    a.innerHTML = confirmHTML('Ya hay partes armadas. ¿Reemplazarlas por lo que pegaste?', 'Sí, reemplazar'); abrirAviso(a);
    a.querySelector('#y').onclick = () => { cerrarAviso(a); reconocer(); };
    a.querySelector('#n').onclick = () => cerrarAviso(a);
  };
  // ---- Publicar (fase 6, SPEC §13.3): el motor convierte el texto con el formato de los Word y decide:
  // bien → publicada; sin acordes → solo letra; sin letra → guardada para el administrador (no se publica).
  $('#cg-pub').onclick = async () => {
    const b = $('#cg-pub'), out = $('#cg-pres');
    if (C.forma === 'pegar' && !C.reconocido && (C.pegado || '').trim()) reconocer();
    if (!C.partes.length) { out.innerHTML = '<p class="err">No hay nada para publicar: pegá la canción o armá las partes.</p>'; return; }
    if (DEMO) { out.innerHTML = '<p class="hint">Modo demo: no se publica nada. Así quedaría la canción.</p>'; return; }
    if (!ADMIN || ADMIN.exp * 1000 < Date.now() + 60000) { setAdmin(null); cargar(); return; }
    datos();
    // Tono elegido distinto del que detectan los acordes (y no es su relativo): se pregunta antes de publicar.
    const sug = tonoSugerido(C), eleg = d.tono.trim();
    if (eleg && sug && !mismoTonoOrelativo(sug, eleg) && C._tonoOk !== eleg && !$('#cg-tq')) {
      const a = document.createElement('div'); a.id = 'cg-tq'; $('#cg-pres').before(a);
      const sh = intervalo(sug, eleg), mover = k => keyAt({ tono: k, tonos: [k], lineas: [] }, sh), nuevo = mover(sug);
      // Si modula, se dice el recorrido ("empiezan en D y suben a Eb") y adónde queda todo al pasarlos ("Eb → E").
      const sec = (tonoSugerido(C, true) || { secuencia: [sug] }).secuencia, b2 = t => `<b>${esc(t)}</b>`;
      const dice = sec.length > 1 ? `parecen empezar en ${b2(sec[0])} y pasar a ${sec.slice(1).map(b2).join(' y después a ')}` : `parecen estar en ${b2(sug)}`;
      a.innerHTML = `<div class="askf confirm" role="alertdialog" aria-label="Revisar el tono"><p class="cq">Detectamos que el tono elegido (<b>${esc(eleg)}</b>) podría no ser el de los acordes cargados: ${dice}.</p>
        <div class="cbtn cgtq"><button type="button" class="primary" id="tq-pasar">Pasar los acordes a ${esc(sec.map(mover).join(' → '))} y publicar</button><button type="button" id="tq-igual">Publicar igualmente</button><button type="button" class="neutro" id="tq-rev">Seguir revisando</button></div></div>`;
      abrirAviso(a); a.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' });
      const fuera = () => { cerrarAviso(a); setTimeout(() => a.remove(), 400); };
      a.querySelector('#tq-rev').onclick = () => { fuera(); $('#cg-tono').focus(); };
      a.querySelector('#tq-igual').onclick = () => { a.remove(); C._tonoOk = eleg; b.click(); };
      a.querySelector('#tq-pasar').onclick = () => {
        // Cada parte con los nombres de su propio tono: la parte que queda en E dice C#m, no Dbm.
        C.partes.forEach(p => { if (p.de || !p.texto) return; const k = tonoSugerido({ partes: [p] }) || sug; p.texto = transponerTexto(p.texto, k, mover(k)); });
        d.tono = nuevo; $('#cg-tono').value = nuevo; guardarCarga(); pintarPartes(); cambio();
        a.remove(); b.click();
      };
      return;
    }
    if (rev) {
      b.disabled = true; b.textContent = 'Guardando…'; out.innerHTML = '';
      try { const r = await ds.aprobarCarga(ADMIN.token, C.revisa, { datos: { ...d }, texto: textoCanonico(C) });
        actualizarCancion(r.cancion); CORRIGE = null; REV_AT = 0; toast(r.word ? 'Corregida y aprobada. Word: ' + r.word : 'Corregida y aprobada.'); go('#/ajustes/revisiones'); }
      catch (x) { b.disabled = false; b.textContent = 'Guardar y aprobar'; if (x.code === 'admin') { setAdmin(null); } out.innerHTML = `<p class="err">${esc(x.message)}</p>`; }
      return;
    }
    const original = C.forma === 'pegar' && C.reconocido && (C.pegado || '').trim() ? C.pegado : textoCanonico(C);
    b.disabled = true; b.textContent = 'Publicando…'; out.innerHTML = '';
    try {
      const r = await ds.publicar(ADMIN.token, { datos: { ...d }, original, texto: textoCanonico(C) });
      BORRADOR = cargaNueva(); guardarCarga();
      if (r.cancion) { MIAS.push(r.id); guardarMias(); }
      if (r.estado === 'guardada') {
        app.innerHTML = `${back()}<h2 class="title">Cargar canción</h2><section class="adm"><p>No pudimos leer la letra de la canción, así que todavía no se publicó.</p><p class="hint">Tu intento quedó guardado y un administrador lo va a revisar.</p><button type="button" class="primary" id="cg-volver">Volver a Canciones</button></section>`;
        $('#cg-volver').onclick = () => go('#/canciones');
        return;
      }
      if (r.cancion) { ds.refresh && ds.refresh(); aplicar([...SONGS.filter(s => s.id !== r.cancion.id), r.cancion], REG, SES, PERS); }
      toast(r.estado === 'solo-letra' ? 'Publicada solo con la letra: no se reconocieron los acordes.' : 'Publicada. Se ve como “Nueva · sin revisar”.');
      desdeRev(''); go('#/cancion/' + r.id);
    } catch (x) {
      b.disabled = false; b.textContent = 'Publicar';
      if (x.code === 'cuenta' || x.code === 'admin') { setAdmin(null); cargar(); return; }
      out.innerHTML = `<p class="err">${esc(x.message)}</p>`;
    }
  };
  pintarPartes(); versiones(); pintarPrevia(); resumen();
  if (rev && !C.reconocido && (C.pegado || '').trim()) reconocer();   // corregir: ya reconocida, lista para tocar
}

// ---------- Vista previa de un tema (Ajustes → Tema, v82) ----------
// Pantalla completa que crece desde el botón tocado. Adentro, 6 tarjetas que se pasan deslizando, cada una con la
// PANTALLA REAL entera y achicada (mismo HTML que la app: hojaHTML y sesHTML) con los tokens del tema (.tema, css/app.css y
// css/temas.css): canción en Músico y en Cantante y una reunión, en claro y en oscuro. Datos fijos (js/vista-tema.js).
// Las pantallas no se tocan (inert). Abajo, siempre a la vista, "Cancelar" (cierra sin cambiar) y "Aplicar".
const TARJETAS = [['m', 'light', 'Canción en Músico, claro'], ['m', 'dark', 'Canción en Músico, oscuro'], ['c', 'light', 'Canción en Cantante, claro'],
  ['c', 'dark', 'Canción en Cantante, oscuro'], ['r', 'light', 'Reunión, claro'], ['r', 'dark', 'Reunión, oscuro']];
let VISTA_AJUSTE = null;   // vuelve a medir las hojas de la vista previa abierta (al girar o al llegar una fuente)
function abrirVista(e, desde, alAplicar) {
  document.querySelector('.vista')?.remove();
  window.cargarFuentesTema?.(e);
  const nombre = e ? TEMAS[e].nombre : 'Zafiro', s = songBy('vista-tu-amor-por-mi');
  const pantalla = ([m, esq]) => m === 'r' ? sesHTML(VISTA_REUNION, 'm', back('#/reuniones'))
    : hojaHTML({ song: s, mode: m, shift: shOrig(s), ctx: null }, back('#/canciones')).html;
  const w = document.createElement('div');
  w.className = 'vista'; w.tabIndex = -1;
  w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-label', `Vista previa del tema ${nombre}`);
  w.innerHTML = `<div class="vista-c" aria-roledescription="carrusel">${TARJETAS.map((t, k) =>
      `<div class="vista-t" role="group" aria-roledescription="tarjeta" aria-label="${k + 1} de ${TARJETAS.length}: ${t[2]}">
        <div class="vista-marco"><div class="vista-p tema" data-esq="${t[1]}"${e ? ` data-estilo="${e}"` : ''} inert><div class="vista-main">${pantalla(t)}</div></div></div></div>`).join('')}</div>
    <div class="vista-bar">
      <p class="vista-cap" aria-live="polite"><b>${esc(nombre)}</b> · <span>${TARJETAS[0][2]}</span></p>
      <div class="vista-puntos">${TARJETAS.map((t, k) => `<button type="button" data-k="${k}" aria-label="Ver ${t[2]}"${k ? '' : ' aria-current="true"'}><i></i></button>`).join('')}</div>
      <div class="vista-bot"><button type="button" class="neutro" id="vista-no">Cancelar</button><button type="button" class="primary" id="vista-si">Aplicar</button></div>
    </div>`;
  document.body.append(w); document.body.classList.add('con-vista');
  const C = w.querySelector('.vista-c'), puntos = [...w.querySelectorAll('.vista-puntos button')], cap = w.querySelector('.vista-cap span');
  // Cada pantalla se arma al tamaño real de este dispositivo (ancho y alto de la ventana; las hojas se ajustan a ese
  // ancho con las letras del tema, igual que en la app) y después se ACHICA entera, con su proporción, hasta entrar en
  // el lugar que deja la barra de abajo: un teléfono chico, centrado, sin recortes ni desplazamiento (v83). Si alguna
  // pantalla es más alta que la ventana, todas toman ese alto, para que ninguna quede cortada.
  const ajustar = () => {
    const W = innerWidth, ps = [...w.querySelectorAll('.vista-p')];
    ps.forEach(p => { p.style.width = W + 'px'; p.style.height = ''; p.style.transform = ''; });
    ps.forEach(p => { const L = p.querySelector('.lines'); if (L) { L.classList.contains('singer') ? fitSinger(L) : fitSheet(L); anchorMixes(p); } });
    const H = Math.max(innerHeight, ...ps.map(p => Math.ceil(p.scrollHeight)));
    const t = w.querySelector('.vista-t'), cs = getComputedStyle(t);
    const aw = t.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), ah = t.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const k = Math.min(1, aw / W, ah / H);
    ps.forEach(p => { p.style.height = H + 'px'; p.style.transform = `scale(${k})`;
      p.parentElement.style.width = Math.floor(W * k) + 'px'; p.parentElement.style.height = Math.floor(H * k) + 'px'; });
  };
  ajustar(); VISTA_AJUSTE = ajustar; document.fonts?.ready.then(() => { if (w.isConnected) ajustar(); });
  let k0 = 0;
  const marcar = () => { const k = Math.max(0, Math.min(TARJETAS.length - 1, Math.round(C.scrollLeft / Math.max(1, C.clientWidth)))); if (k === k0) return; k0 = k;
    puntos.forEach((b, i) => { if (i === k) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); }); cap.textContent = TARJETAS[k][2]; };
  C.addEventListener('scroll', marcar, { passive: true });
  const ir = k => C.scrollTo({ left: k * C.clientWidth, behavior: reduced() ? 'auto' : 'smooth' });
  puntos.forEach((b, i) => b.onclick = () => ir(i));
  // Crece desde el botón tocado (como abrir una canción); al cerrar se achica hacia él.
  const rDesde = () => enPantalla(desde);
  const r0 = rDesde();
  if (!reduced() && r0) w.animate([{ transform: aCaja(r0), opacity: 0 }, { opacity: 1, offset: .45 }, { transform: 'none', opacity: 1 }], { duration: T.abrir, easing: EASE });
  w.focus({ preventScroll: true });
  let cerrada = false;
  const cerrar = aplicar => {
    if (cerrada) return; cerrada = true; VISTA_AJUSTE = null; w.classList.add('cierra');
    removeEventListener('hashchange', alNavegar); w.removeEventListener('keydown', teclas);
    document.body.classList.remove('con-vista');
    if (aplicar) alAplicar();
    const r = rDesde(), fin = () => { w.remove(); if (desde.isConnected) desde.focus({ preventScroll: true }); };
    if (reduced()) return fin();
    w.getAnimations().forEach(a => a.cancel()); w.style.pointerEvents = 'none';
    w.animate([{ transform: 'none', opacity: 1 }, { opacity: 1, offset: .35 }, { transform: r ? aCaja(r) : 'scale(.96)', opacity: 0 }], { duration: T.volver, easing: EASE, fill: 'forwards' }).finished.then(fin, fin);
  };
  const alNavegar = () => cerrar(false);
  const teclas = ev => { if (ev.key === 'Escape') cerrar(false);
    else if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') { ev.preventDefault(); ir(Math.max(0, Math.min(TARJETAS.length - 1, k0 + (ev.key === 'ArrowRight' ? 1 : -1)))); } };
  addEventListener('hashchange', alNavegar); w.addEventListener('keydown', teclas);
  w.querySelector('#vista-no').onclick = () => cerrar(false);
  w.querySelector('#vista-si').onclick = () => cerrar(true);
}

// ---------- Inicio ----------
// Al abrir (29-11-2026): si el teléfono ya tiene los datos de la última vez, la app se muestra al instante con ellos y
// pide lo nuevo al motor por detrás (porDetras). Si llegó algo distinto, la pantalla abierta se vuelve a dibujar sola,
// sin animación y en el mismo lugar (redibujar). La primera vez, o con "Actualizar", espera al motor como antes.
async function traer(force) {
  if (force) await ds.refresh();
  // Los cuatro pedidos al motor salen juntos (29-11-2026): antes se esperaba a las canciones para pedir los otros
  // tres, ~1,3 s más al abrir. En modo demo las reuniones de ejemplo se arman al leer las canciones: ahí va en orden.
  const otros = () => Promise.all([ds.getRegistro(), ds.listReuniones(), ds.getPersonas()]);
  const [songs, resto] = DEMO ? [await ds.getSongs(), await otros()] : await Promise.all([ds.getSongs(), otros()]);
  return [songs, ...resto];
}
// v139 (Lautaro: "cargué datos, volví para atrás, entré y ya estaba todo borrado"): una respuesta del motor que salió
// antes de guardar un dato traía la canción sin él y lo pisaba. Lo guardado se recuerda (también en el teléfono) y se
// vuelve a poner hasta que el motor lo devuelve igual o más nuevo.
const DATOS_KEY = 'cancionero.datosLocales';
let DATOS_LOC = (() => { try { return JSON.parse(localStorage.getItem(DATOS_KEY)) || {}; } catch (e) { return {}; } })();
const fechaDatos = v => ((v && v.datosCambios) || [])[0]?.fecha || '';
function recordarDatos(id, v) { DATOS_LOC[id] = v; try { localStorage.setItem(DATOS_KEY, JSON.stringify(DATOS_LOC)); } catch (e) {} }
function ponerDatosLocales(songs) {
  let cambio = false;
  songs.forEach(s => { const v = DATOS_LOC[s.id]; if (!v) return;
    if (fechaDatos(s) >= fechaDatos(v)) { delete DATOS_LOC[s.id]; cambio = true; } else Object.assign(s, v); });
  if (cambio) try { localStorage.setItem(DATOS_KEY, JSON.stringify(DATOS_LOC)); } catch (e) {}
}
function aplicar(songs, reg, ses, pers) {
  songs = songs.filter(s => !s.verDe);   // las versiones de la planilla se vuelven a armar abajo
  ponerDatosLocales(songs);
  if (songs.length) { songs.forEach(s => { NOMBRES_VISTOS[s.id] = TITULOS[s.id] || s.titulo; }); try { localStorage.setItem('cancionero.vistos', JSON.stringify(NOMBRES_VISTOS)); } catch (e) {} }
  songs.forEach(s => { if (TITULOS[s.id]) s.titulo = TITULOS[s.id]; s.oculta = OCULTAS.includes(s.id); });
  // Varias versiones en la planilla y un solo Word (05-12-2026, SPEC §0): cada versión es una fila más que abre ese Word,
  // con su intérprete y su tono original. El id "<id>~n" queda en la app: al motor y a las reuniones va el del Word (rid).
  const extra = [];
  songs.forEach(s => (s.versiones || []).forEach((v, k) => {
    // Si esa versión ya tiene su propio Word ("Este es mi deseo (Andrea)"), no se repite: ese Word toma los datos que le faltan.
    const ya = songs.filter(o => o !== s && claveT(o.titulo).startsWith(claveT(s.titulo.replace(VARIANTE, ''))) && v.interprete && claveT(interp(o)) === claveT(v.interprete));
    ya.forEach(o => Object.keys(v).forEach(c => { if (v[c] && !o[c]) o[c] = v[c]; }));
    if (!ya.length) extra.push({ ...s, ...v, id: s.id + '~' + (k + 1), verDe: s.id, verI: v.interprete, versiones: undefined, datosCambios: [], linkDe: undefined, interpreteDePlanilla: true });
  }));
  SONGS = prepare(songs.concat(extra));
  REG = reg; SES = ses; PERS = pers;
  armarGrupos();
}
// Novedades del Inicio (v160): las manda el motor en cada canción ("nov": { tipo, f }), iguales para todos, de los
// últimos 3 días; la más nueva arriba. Sin revisar no cuenta (aparece recién al aprobarla).
const NOV_DIAS = 3;
const novedades = () => { const lim = Date.now() - NOV_DIAS * 864e5;
  return SONGS.filter(s => s.nov && !s.verDe && s.estado !== 'nueva' && Date.parse(s.nov.f) > lim).sort((a, b) => b.nov.f.localeCompare(a.nov.f)); };
const cuandoNov = f => { const d = Math.round((new Date(isoOf(new Date()) + 'T00:00') - new Date(isoOf(new Date(f)) + 'T00:00')) / 864e5);
  return d <= 0 ? 'hoy' : d === 1 ? 'ayer' : 'hace ' + d + ' días'; };

// Pantalla siempre encendida (v157, Ajustes): pide al navegador que no apague la pantalla mientras la app esté a la vista.
let LOCK = null;
async function mantenerEncendida() {
  if (!('wakeLock' in navigator)) return;
  if (!P.encendida || document.visibilityState !== 'visible') { if (LOCK) { LOCK.release().catch(() => {}); LOCK = null; } return; }
  if (!LOCK) try { LOCK = await navigator.wakeLock.request('screen'); LOCK.addEventListener('release', () => { LOCK = null; }); } catch (e) {}
}
document.addEventListener('visibilitychange', mantenerEncendida);   // al volver a la app el navegador lo soltó: se pide de nuevo
mantenerEncendida();

// Canción de una reunión (v157): deslizar o el pedal pasan a la anterior / siguiente, como los botones de abajo.
const enCancionReu = () => /^#\/reunion\/[^/]+\/\d+$/.test(location.hash) && !document.querySelector('.tsheetw:not(.cierra), .askf');
const pasar = d => { const b = $(d > 0 ? '#nx' : '#pv'); if (b) b.click(); };
// Pedal Bluetooth: se presenta como teclado. Flechas izquierda/derecha cambian de canción; AvPág/RePág bajan o suben
// una pantalla y, al llegar al final (o al principio), pasan a la siguiente (o a la anterior).
document.addEventListener('keydown', e => {
  if (!enCancionReu() || e.altKey || e.ctrlKey || e.metaKey) return;
  const a = document.activeElement; if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a?.isContentEditable) return;
  const fin = innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
  if (e.key === 'ArrowRight' || e.key === 'PageDown' && fin) { e.preventDefault(); pasar(1); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp' && scrollY <= 0) { e.preventDefault(); pasar(-1); }
});
// Deslizar de costado (no en lo que ya se desplaza de costado, como un renglón largo de acordes).
let TOQUE = null;
document.addEventListener('touchstart', e => { TOQUE = enCancionReu() && e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: e.target } : null; }, { passive: true });
document.addEventListener('touchend', e => {
  const t0 = TOQUE; TOQUE = null; if (!t0) return;
  const dx = e.changedTouches[0].clientX - t0.x, dy = e.changedTouches[0].clientY - t0.y;
  if (Math.abs(dx) < 80 || Math.abs(dy) > Math.abs(dx) / 2) return;
  for (let n = t0.t; n && n !== document.body; n = n.parentElement) if (n.scrollWidth > n.clientWidth + 2 && getComputedStyle(n).overflowX !== 'visible') return;
  pasar(dx < 0 ? 1 : -1);
}, { passive: true });
// Primera carga sin nada guardado: la forma de la pantalla en gris mientras llegan los datos. index.html ya trae la del
// Inicio; en una lista (al recargar ahí) se pone la de la lista.
const ESQ_LISTA = `<div class="esq" aria-busy="true" aria-label="Cargando"><span class="esq-back"></span><span class="esq-tit"></span><span class="esq-buscar"></span>${'<span class="esq-fila"><i></i><i></i><b></b></span>'.repeat(9)}</div>`;
/** Devuelve true si mostró lo guardado (y hay que pedir lo nuevo por detrás). */
async function load(force) {
  NUEVOS = null; CARGA++;
  const g = !force && !DEMO && ds.guardado ? ds.guardado() : null;
  if (g) { aplicar(g.canciones, g.historial, g.reuniones, g.personas); return true; }
  if (CARGA === 1 && /^#\/(canciones|reuniones|historial)$/.test(location.hash)) app.innerHTML = ESQ_LISTA;
  aplicar(...await traer(force));
  return false;
}

// Datos nuevos que llegaron por detrás. Se descartan si mientras tanto se guardó algo (lo de la pantalla es más nuevo).
// También se descartan si mientras tanto se tocó "Actualizar" (CARGA cambia): lo de esa carga es más nuevo.
let NUEVOS = null, MANTENER = null, CARGA = 0;
async function porDetras() {
  const n = ds.escrituras, c = CARGA; ds.cambio = false;
  let d; try { d = await traer(); } catch (e) { paintStatus(); return; }
  paintStatus();
  if (!ds.cambio || ds.escrituras !== n || CARGA !== c) return;
  NUEVOS = { d, n }; redibujar();
}
/** Pasa los datos nuevos a la app. Fuera de render(), solo si no hay nada a medio hacer en la pantalla. */
function aplicarNuevos(enRender) {
  if (!NUEVOS) return false;
  if (ds.escrituras !== NUEVOS.n) { NUEVOS = null; return false; }
  if (!enRender && ocupada()) return false;
  aplicar(...NUEVOS.d); NUEVOS = null; return true;
}
// A medio hacer: escribiendo, con una hoja o pregunta abierta, editando (reunión, partes, acordes), en Ajustes,
// guardando o con la copia para imprimir. Ahí se espera: los datos nuevos entran al salir o al cerrar la hoja.
const ocupada = () => { const a = document.activeElement;
  return !!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) || !!document.querySelector('.tsheetw:not(.cierra) .tsheet, :not(.cierra) > .askf')
    || /^#\/(reunion\/[^/]+\/editar|reuniones\/nueva|ajustes)/.test(location.hash) || !!view.editAc || pendientes > 0
    || document.body.classList.contains('pcopia'); };
const claveVista = (s, ctx) => ctx ? (ctx.item.pid || ctx.item.id || '') + '|' + ctx.item.tono : s.id;
function redibujar() {
  const F = firmas();   // lo que se ve antes (se compara después de redibujar)
  if (!aplicarNuevos(false)) return;
  const y = scrollY;
  if (view.song && /^#\/(cancion|reunion)\/[^/]+\/[^/]+$/.test(location.hash)) MANTENER = { hash: location.hash, k: claveVista(view.song, view.ctx), shift: view.shift };
  pantalla(); MANTENER = null;
  scrollTo(0, y);
  resaltarCambios(F);
}
// Safari en iPhone solo muestra :active (botones que se achican al tocarlos) si la página escucha touchstart.
document.addEventListener('touchstart', () => {}, { passive: true });
// Si quedaron datos esperando, entran apenas se termina lo que se estaba haciendo.
document.addEventListener('focusout', () => setTimeout(() => NUEVOS && redibujar(), 0));
document.addEventListener('click', () => setTimeout(() => NUEVOS && redibujar(), 60));

// Nombre de la iglesia en el encabezado: el guardado en el teléfono al instante y el del motor en paralelo con la carga
// (SPEC §0, 30-11-2026: sin nombre fijo en index.html, que mostraba "IBSI MAS" hasta que respondía el motor).
const ponerIglesia = n => { const c = document.querySelector('.church'); if (c && n) c.textContent = 'Alabanza · ' + n; };
if (ds.info) {
  try { INFO = ds._read('info', {}) || {}; } catch (e) { INFO = {}; }
  ponerIglesia(INFO.nombre);
  ds.info().then(i => { INFO = i || {}; ponerIglesia(INFO.nombre); }).catch(() => {});
}

(async () => {
  let guardado;
  try { guardado = await load(); }
  catch (e) { app.innerHTML = `<p class="err">${esc(e.message)} Revisá la conexión y recargá la página.</p>`; return; }
  navInit(); paintStatus(); render();
  if (guardado) porDetras();
  // Sesión guardada de antes de los roles (v96): se pide el rol por detrás, así ✎ y lo de admin quedan bien.
  if (ADMIN && !ADMIN.rol && !DEMO) pedirRol().catch(() => {});
  if ('serviceWorker' in navigator) {
    // Versión nueva: al abrir la app o al volver a ella (desde segundo plano) se busca un sw.js nuevo; cuando
    // toma el control, la página se recarga sola en la misma pantalla (después de terminar los guardados pendientes).
    // Si antes no había service worker (primera visita) no se recarga.
    let ctl = navigator.serviceWorker.controller, recargando = false;
    navigator.serviceWorker.addEventListener('controllerchange', async () => {
      const antes = ctl; ctl = navigator.serviceWorker.controller;
      if (!antes || recargando) return; recargando = true;
      await colaGuardar;
      // Al volver del diálogo de impresión (visibilitychange) no se recarga encima de la copia: espera al próximo cambio de pantalla.
      if (document.body.classList.contains('pcopia')) { recargaPendiente = true; return; }
      location.reload();
    });
    navigator.serviceWorker.register('sw.js').then(reg => {
      SWREG = reg;
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch(() => {});
  }
})();
