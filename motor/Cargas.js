// Canciones cargadas desde la app (SPEC §13.3, fase 6): se publican primero y se revisan después.
// Guardadas en Datos/cargas.json: [{ id, estado, email, nombre, fecha, datos, original, texto, motivo?, song? }]
//   estado 'publicada'  → se ve en la app con la marca "Nueva · sin revisar" (song.estado = 'nueva').
//   estado 'solo-letra' → igual, pero sin acordes (song.sinAcordes): en Músico dice "sin acordes todavía".
//   estado 'guardada'   → no se pudo leer ni la letra: no se publica, queda para "Revisiones pendientes" (fase 7).
// La app manda el texto armado con el formato de los Word ("Título [Tono]", "[Coro] x2", acordes arriba de la letra)
// y el motor lo convierte con el MISMO conversor que los Word (convertirParrafos_), así no hay dos conversores.
// Las canciones publicadas se suman a cancionero_ (Store.js): reuniones, datos y búsquedas las ven como a cualquier otra.

const LIM_CARGA_ = { bytes: 20000, porHora: 10, total: 500 };

function cargas_(ig) {
  const k = ck_(ig, 'cargas');
  let c = cacheGet_(k); if (c) return c;
  c = leerJson_(datos_(ig), 'cargas.json', []); cachePut_(k, c); return c;
}
/** Canciones de las cargas publicadas, para sumar al cancionero. */
function cancionesCargadas_(ig) {
  // Las aprobadas con Word (fase 8) ya están en cancionero.json como cualquier Word importado.
  return cargas_(ig).filter(x => x.song && !x.word && (x.estado === 'publicada' || x.estado === 'solo-letra' || x.estado === 'aprobada')).map(x => x.song);
}

/** Texto con el formato de los Word → { estado, song?, motivo? } (publicar y aprobar con corrección). */
function convertirCarga_(id, datos, texto) {
  const carga = { estado: 'guardada' };
  try {
    // El conversor pide "Título [Tono]" en el primer renglón: sin tono (canción sin acordes) se pone el escrito o C.
    const R = texto.replace(/[​-‍⁠﻿­]/g, '').replace(/[   -   　]/g, ' ').replace(/\r/g, '')
      .replace(/([A-G][#b]?[^\s()]*)\((\d+)([+-])\)/g, (m, a, n, s) => a + '(' + (s === '-' ? 'b' : '#') + n + ')').split('\n'), i0 = R.findIndex(l => l.trim());
    if (i0 < 0) R.unshift((datos.titulo || 'Canción nueva') + ' [' + (datos.tono || 'C') + ']');
    else if (!/\[[^\]]+\]\s*$/.test(R[i0])) R[i0] = R[i0].trim() + ' [' + (datos.tono || 'C') + ']';
    const conv = convertirParrafos_(R.map(l => ({ runs: [{ text: l, bold: false }] })));
    const conAcordes = conv.lineas.some(l => l.t === 'pair' || l.t === 'ch' || l.t === 'mix');
    const conLetra = conv.lineas.some(l => l.t === 'ly' || l.t === 'pair' || l.t === 'mix');
    if (!conLetra && !conAcordes) carga.motivo = 'No se reconoció la letra.';
    else {
      const song = { id, titulo: datos.titulo || 'Canción nueva', interprete: datos.interprete, tono: conv.tono || datos.tono || 'C',
                     lineas: conv.lineas, bpm: datos.bpm, estado: 'nueva', fuente: 'carga' };
      if (datos.tono) song.tonoOriginal = datos.tono;
      if (datos.link) song.link = datos.link;
      if (!conAcordes) { song.sinAcordes = true; carga.motivo = 'No se reconocieron los acordes.'; }
      else try { analizarTonos_(song, song.tono); } catch (e) { /* sin análisis de tonos: se publica igual */ }
      carga.song = song; carga.estado = conAcordes ? 'publicada' : 'solo-letra';
    }
  } catch (e) { carga.motivo = 'Error al leerla: ' + (e && e.message || e); delete carga.song; carga.estado = 'guardada'; }
  if (!carga.song) delete carga.song;
  return carga;
}

/** Publicar una carga. email/nombre: la cuenta verificada. Devuelve { id, estado, cancion? }. */
function publicarCarga_(ig, email, nombre, b) {
  const original = String(b.original || ''), texto = String(b.texto || '');
  if (original.length > LIM_CARGA_.bytes || texto.length > LIM_CARGA_.bytes) throw apiError_('La canción es demasiado larga.', 'limite');
  if (!original.trim() && !texto.trim()) throw apiError_('No hay nada para publicar.', 'vacio');
  const L = cargas_(ig).slice(), hora = Date.now() - 3600000;
  if (L.filter(x => x.email === email && Date.parse(x.fecha) > hora).length >= LIM_CARGA_.porHora)
    throw apiError_('Ya cargaste muchas canciones en la última hora. Probá más tarde.', 'limite');
  if (L.filter(x => SIN_REVISAR_.includes(x.estado)).length >= LIM_CARGA_.total) throw apiError_('Hay demasiadas canciones esperando revisión.', 'limite');
  const d = b.datos || {}, txt = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const datos = { titulo: txt(d.titulo, 120), interprete: txt(d.interprete, 80), tono: txt(d.tono, 12), bpm: Math.max(0, Math.min(400, Math.round(+d.bpm || 0))) || null, link: txt(d.link, 300) };
  const id = 'n-' + Utilities.getUuid().slice(0, 8);
  const carga = Object.assign({ id, email, nombre: nombre || '', fecha: new Date().toISOString(), datos, original, texto }, medir_('convertir', () => convertirCarga_(id, datos, texto)));
  L.unshift(carga);
  medir_('escribir', () => escribirJson_(datos_(ig), 'cargas.json', L));
  cacheDel_(ck_(ig, 'cargas'));
  // "Canciones cargadas" (Cuentas) se cuenta de cargas.json: ya no se abre la planilla al publicar (tardaba 1-2 s).
  return { id, estado: carga.estado, motivo: carga.motivo || '', cancion: carga.song || null };
}

// ---- Revisiones pendientes (fase 7, SPEC §13.4; decisiones de Lautaro del 01-12-2026) ----
// Dueño y Administrador ven las cargas sin revisar (publicadas, solo letra y guardadas) y las aprueban o rechazan.
//   Aprobar: deja de decir "Nueva · sin revisar" (estado 'aprobada'). Con texto corregido (desde el armador), se vuelve a
//            convertir; tiene que quedar con letra. Se genera el Word en "Letra y Acordes" (fase 8, Word.js).
//   Rechazar: deja de verse (como borrarla); motivo opcional, que ve quien la cargó en Ajustes ("Mis canciones cargadas").
const SIN_REVISAR_ = ['publicada', 'solo-letra', 'guardada'];

function revisiones_(ig) {
  return cargas_(ig).filter(x => SIN_REVISAR_.includes(x.estado)).map(x => ({ id: x.id, estado: x.estado, email: x.email, nombre: x.nombre,
    fecha: x.fecha, datos: x.datos, original: x.original, texto: x.texto, motivo: x.motivo || '', titulo: x.song ? x.song.titulo : (x.datos.titulo || 'Sin nombre') }));
}

function aprobarCarga_(ig, id, email, b) {
  const L = cargas_(ig).slice(), c = L.find(x => x.id === id);
  if (!c || !SIN_REVISAR_.includes(c.estado)) throw apiError_('Esa carga ya no está pendiente.', 'no-existe');
  if (b.texto != null) {
    const texto = String(b.texto), d = b.datos || {}, txt = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
    if (texto.length > LIM_CARGA_.bytes) throw apiError_('La canción es demasiado larga.', 'limite');
    const datos = { titulo: txt(d.titulo, 120), interprete: txt(d.interprete, 80), tono: txt(d.tono, 12), bpm: Math.max(0, Math.min(400, Math.round(+d.bpm || 0))) || null, link: txt(d.link, 300) };
    const r = convertirCarga_(id, datos, texto);
    if (!r.song) throw apiError_(r.motivo || 'No se reconoció la letra.', 'formato');
    c.datos = datos; c.texto = texto; c.song = r.song; c.motivo = r.motivo || '';
  }
  if (!c.song) throw apiError_('No tiene letra: corregila antes de aprobarla.', 'formato');
  delete c.song.estado;
  // Fase 8: el Word en "Letra y Acordes" (Word.js). Si falla, no se aprueba (nada queda a medias).
  const cancion = wordDeCarga_(ig, c);
  // La app alimenta la planilla (05-12-2026, Planilla.js): fila nueva al final. Si falla, la canción queda aprobada igual y avisa al Dueño.
  if (ig.prueba) try { agregarFilaPlanilla_(ig, cancion, c.word); }
    catch (e) { agregarAviso_(ig, { que: 'planilla', quien: email, cancion: id, titulo: cancion.titulo, campos: ['fila nueva'], error: String(e && e.message || e).slice(0, 200) }); }
  c.estado = 'aprobada'; c.revision = { quien: email, fecha: new Date().toISOString() };
  escribirJson_(datos_(ig), 'cargas.json', L);
  cacheDel_(ck_(ig, 'cargas'));
  anotarNovedad_(ig, cancion && cancion.id || id, 'nueva');
  return { id, cancion, word: c.word.nombre };
}

function rechazarCarga_(ig, id, email, motivo) {
  const L = cargas_(ig).slice(), c = L.find(x => x.id === id);
  if (!c || !SIN_REVISAR_.includes(c.estado)) throw apiError_('Esa carga ya no está pendiente.', 'no-existe');
  c.estado = 'rechazada'; c.revision = { quien: email, fecha: new Date().toISOString(), motivo: String(motivo || '').trim().slice(0, 300) };
  escribirJson_(datos_(ig), 'cargas.json', L);
  cacheDel_(ck_(ig, 'cargas'));
  return { id };
}

/** Las cargas de una cuenta, para "Mis canciones cargadas" (sin las borradas). */
function misCargasDetalle_(ig, email) {
  return cargas_(ig).filter(x => x.email === email && x.estado !== 'borrada').slice(0, 50).map(x => ({ id: x.id,
    titulo: x.song ? x.song.titulo : (x.datos.titulo || 'Sin nombre'), estado: x.estado, fecha: x.fecha, rechazo: x.estado === 'rechazada' ? (x.revision.motivo || '') : '' }));
}
