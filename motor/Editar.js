// Editar una canción desde la lista (02-12-2026, pedido por Lautaro; SPEC §13.6):
//   Dueño: el cambio se guarda en el Word de "Letra y Acordes".
//   Administrador: igual, y el Dueño recibe un aviso.
//   Usuario: el cambio queda como sugerencia en "Revisiones pendientes"; un Dueño o Administrador la aprueba (se guarda
//            en el Word, como si la hubiera hecho él) o la rechaza.
// La app manda las líneas de la canción entera (mismo formato que la base, en el tono del Word). El motor arma el texto
// del Word con las medidas de Times New Roman (las mismas que usa el conversor para ubicar los acordes): así, al volver
// a leer el Word, cada acorde cae en la misma sílaba. El Word viejo va a la papelera de Drive (se puede recuperar
// 30 días) y el nuevo toma su lugar con el mismo nombre; la canción conserva su id (reuniones, datos, historial).

const LIM_SUG_ = { porHora: 10, total: 300 };

/**
 * Líneas de la canción → { texto, negrita } del Word, con los acordes en su lugar medido en Times New Roman.
 * negrita: índices (desde 0, sin el renglón del título) de los renglones de acordes, en negrita como en los Word.
 */
function textoWordDeLineas_(lineas) {
  const ESP = ancho_(' ', false), out = [], negrita = [];
  const ac = t => { negrita.push(out.length); out.push(t); };
  const w = (t, bold) => Array.from(t).reduce((a, ch) => a + ancho_(ch, bold), 0);
  (lineas || []).forEach(l => {
    if (l.t === 'blank') out.push('');
    else if (l.t === 'sec') out.push((l.mod ? '(' + l.mod + ') ' : '') + '[' + l.v + ']');   // "(SUBE) [Inter]"
    else if (l.t === 'ch' || l.t === 'mix') ac(String(l.v));
    else if (l.t === 'ly') out.push(String(l.v));
    else if (l.t === 'pair') {
      // Letra con los acordes encima, cada acorde sobre el comienzo de su sílaba. Si no entra después del anterior,
      // la letra se estira con "_" justo antes de esa sílaba: el conversor no los cuenta al ubicar el acorde y los borra.
      let fila = '', anchoFila = 0, letra = '';
      l.segs.forEach(([c0, t]) => {
        if (c0) {
          // "D (F#m)" / "(F#m) A9" se escriben pegados: el conversor los vuelve a separar igual. Una nota con palabras, como está.
          const nota = (String(c0).match(NOTA_RE) || []).some(esNota_);
          const c = !nota ? c0.replace(/\s+(?=\()/g, '').replace(/\)\s+(?=[A-G])/g, ')') : c0;
          const min = fila ? anchoFila + ESP : 0;           // al menos un espacio después del acorde anterior
          while (w(letra, false) < min) letra += '_';
          const x = w(letra, false);
          let n = fila ? 1 : 0;
          while (anchoFila + (n + 1) * ESP <= x + ESP / 2) n++;
          fila += ' '.repeat(n) + c; anchoFila += n * ESP + w(c, true);
        }
        letra += t;
      });
      ac(fila); out.push(letra.replace(/\s+$/, ''));
    }
  });
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return { texto: out.join('\n'), negrita };
}

/** Párrafos del Word (como los lee el conversor). neg: índices de los renglones en negrita, contando el título. */
const parrafosDe_ = (texto, neg) => texto.split('\n').map((l, i) => ({ runs: l ? [{ text: l, bold: neg ? neg.has(i) : i > 0 && !/^\s*\[/.test(l) && !!l.trim() && chordy_(l) }] : [] }));

/** Valida las líneas que manda la app. */
function lineasValidas_(L) {
  if (!Array.isArray(L) || !L.length || L.length > 1500) throw apiError_('La canción quedó vacía o es demasiado larga.', 'formato');
  const s = v => String(v == null ? '' : v).slice(0, 400);
  const out = L.map(l => {
    if (!l || typeof l !== 'object') throw apiError_('Formato inválido.', 'formato');
    if (l.t === 'blank') return { t: 'blank' };
    if (l.t === 'sec') return Object.assign({ t: 'sec', v: s(l.v).replace(/[\r\n\[\]]/g, ' ').trim() }, /^[A-Za-zÁÉÍÓÚáéíóú ]{2,12}$/.test(l.mod || '') ? { mod: l.mod } : {});
    if (l.t === 'ly' || l.t === 'ch' || l.t === 'mix') return { t: l.t, v: s(l.v).replace(/[\r\n]/g, ' ') };
    if (l.t === 'pair' && Array.isArray(l.segs)) return { t: 'pair', segs: l.segs.slice(0, 60).map(x => [s(x && x[0]).replace(/\s+/g, ' ').trim(), s(x && x[1]).replace(/[\r\n]/g, ' ')]) };
    throw apiError_('Formato inválido.', 'formato');
  });
  if (!out.some(l => l.t === 'pair' || l.t === 'ly' || l.t === 'mix' || l.t === 'ch')) throw apiError_('La canción quedó vacía.', 'formato');
  return out;
}

/** El Word de una canción importada: { file, nombre, estado } o error. */
function wordDeCancion_(ig, id) {
  const datos = datos_(ig), estado = leerJson_(datos, 'import-estado.json', { archivos: {}, canciones: {} });
  const fid = Object.keys(estado.archivos || {}).find(k => estado.archivos[k].id === id && !estado.archivos[k].error);
  if (!fid) throw apiError_('Esta canción no tiene Word en "Letra y Acordes" (si es una carga nueva, primero hay que aprobarla).', 'sin-word');
  let file; try { file = DriveApp.getFileById(fid); if (file.isTrashed()) throw new Error('papelera'); } catch (e) { throw apiError_('No se encontró el Word de esta canción en el Drive. Reimportá y probá de nuevo.', 'sin-word'); }
  return { file, nombre: file.getName(), estado, datos };
}

/** Guarda las líneas en el Word de la canción (reemplaza el archivo). Devuelve la canción nueva (con datos). */
function guardarEnWord_(ig, id, lineas, nombreNuevo) {
  if (!ig.letrasId) throw apiError_('Falta configurar la carpeta "Letra y Acordes" de esta iglesia.', 'config');
  const w = wordDeCancion_(ig, id), { file, estado, datos } = w, nombre = nombreNuevo || w.nombre;
  const viejo = estado.canciones && estado.canciones[id];
  const tono = (/\[([^\]]+)\]\s*(?:\.docx)?$/i.exec(nombre) || [])[1] || (viejo && viejo.tono) || 'C';
  const titulo = nombre.replace(/\.docx$/i, '').replace(/\s*\[[^\]]*\]\s*$/, '').trim();
  const tw = textoWordDeLineas_(lineas), neg = new Set(tw.negrita.map(i => i + 1));
  const texto = titulo + ' [' + tono + ']\n' + tw.texto;
  // Antes de tocar el Drive: el texto se vuelve a convertir; si no queda con letra, no se guarda nada.
  const prueba = convertirParrafos_(parrafosDe_(texto, neg));
  if (!prueba.lineas.some(l => l.t === 'pair' || l.t === 'ly' || l.t === 'mix')) throw apiError_('La canción quedó sin letra: no se guardó.', 'formato');
  const carpeta = DriveApp.getFolderById(ig.letrasId);
  const f = medir_('word-crear', () => carpeta.createFile(docxDe_(texto, nombre, neg)));
  try {
    const r = cancionDe_(nombre, parrafosDe_(texto, neg), id, {}, []);
    r.song.id = id;
    // Lo que no sale del Word se conserva (título de la planilla, intérprete del nombre del archivo, estado).
    if (viejo) { if (!nombreNuevo) r.song.titulo = viejo.titulo || r.song.titulo; if (viejo.interprete && !r.song.interprete) r.song.interprete = viejo.interprete; }
    const fidViejo = Object.keys(estado.archivos).find(k => estado.archivos[k].id === id && !estado.archivos[k].error);
    const prev = estado.archivos[fidViejo] || {};
    delete estado.archivos[fidViejo];
    estado.canciones[id] = r.song;
    estado.archivos[f.getId()] = { upd: f.getLastUpdated().getTime(), v: CONV_V, nombre, id, enPlanilla: prev.enPlanilla, dudas: r.dudas, cambio: true };
    escribirJson_(datos, 'import-estado.json', estado);
    escribirJson_(subcarpeta_(datos, 'canciones'), id + '.json', r.song);
    const todas = leerJson_(datos, 'cancionero.json', []).map(s => s.id === id ? r.song : s);
    escribirJson_(datos, 'cancionero.json', todas);
    cacheDel_(ck_(ig, 'cancionero'));
    // El Word viejo, a la papelera (se recupera desde Drive durante 30 días).
    try { file.setTrashed(true); } catch (e) { /* queda duplicado; la próxima importación lo muestra */ }
    anotarNovedad_(ig, id, 'actualizada');
    return conDatos_(r.song, leerJson_(datos, 'datos-canciones.json', {}));
  } catch (e) {
    try { f.setTrashed(true); } catch (e2) {}
    if (e && e.api) throw e;
    throw apiError_('No se pudo guardar el Word: ' + (e && e.message || e), 'word');
  }
}

/** "Digno (Elevation) [C].docx" → { base: "Digno (Elevation)", resto: " [C].docx" }: lo que se puede renombrar y lo que queda. */
function partesNombreWord_(nombre) {
  const i = nombre.indexOf('[');
  return i > 0 ? { base: nombre.slice(0, i).trim(), resto: ' ' + nombre.slice(i).trim() } : { base: nombre.replace(/\.docx$/i, '').trim(), resto: '.docx' };
}

/**
 * Cambiar el nombre de una canción con Word (04-12-2026; Dueño y Administrador). Se cambia lo que va antes del [tono]
 * en el nombre del Word y el título del Word; la canción conserva su id, reuniones e historial. Los datos que venían
 * de la fila de la planilla con el nombre viejo (intérprete, tono original, BPM, links) se copian a la canción para no
 * perderlos (la planilla no se toca: una fila puede servir a varios Word del mismo nombre).
 */
function renombrarCancion_(ig, email, rol, id, nuevo) {
  const base = String(nuevo || '').replace(/\s+/g, ' ').trim();
  if (!base || base.length > 120 || /[[\]/\\:*?"<>|]/.test(base)) throw apiError_('Nombre inválido: sin [ ] ni / \\ : * ? " < > |, hasta 120 letras.', 'formato');
  const s = cancioneroConDatos_(ig).find(x => x.id === id);
  if (!s) throw apiError_('No existe esa canción.', 'no-existe');
  const { nombre, datos } = wordDeCancion_(ig, id), p = partesNombreWord_(nombre);
  if (p.base === base) return { cancion: s };
  const d = leerJson_(datos, 'datos-canciones.json', {}), x = d[id] || { cambios: [] };
  let hay = false;
  CAMPOS_DATOS_.forEach(k => { if (s[k] && x[k] === undefined) { x[k] = s[k]; hay = true; } });
  if (hay) { d[id] = x; escribirJson_(datos, 'datos-canciones.json', d); cacheDel_(ck_(ig, 'datos-canciones')); }
  const cancion = guardarEnWord_(ig, id, lineasValidas_(s.lineas), base + p.resto);
  if (rol === 'admin') agregarAviso_(ig, { quien: email, que: 'nombre', cancion: id, titulo: p.base + ' → ' + base });
  return { cancion };
}

// ---- Sugerencias de cambio (Usuario) ----
function sugerencias_(ig) { return leerJson_(datos_(ig), 'sugerencias.json', []); }

/** Editar la canción: Dueño y Administrador guardan en el Word; un Usuario deja una sugerencia. */
function editarCancion_(ig, t, rol, id, lineas, nota) {
  const s = cancioneroConDatos_(ig).find(x => x.id === id);
  if (!s) throw apiError_('No existe esa canción.', 'no-existe');
  const L = lineasValidas_(lineas);
  if (rol === 'duenio' || rol === 'admin') {
    const cancion = guardarEnWord_(ig, id, L);
    if (rol === 'admin') agregarAviso_(ig, { quien: t.email, que: 'letra', cancion: id, titulo: s.titulo });
    return { guardada: true, cancion };
  }
  const S = sugerencias_(ig), hora = Date.now() - 3600000;
  if (S.filter(x => x.email === t.email && Date.parse(x.fecha) > hora).length >= LIM_SUG_.porHora) throw apiError_('Ya mandaste muchas sugerencias en la última hora. Probá más tarde.', 'limite');
  if (S.filter(x => x.estado === 'pendiente').length >= LIM_SUG_.total) throw apiError_('Hay demasiadas sugerencias esperando revisión.', 'limite');
  const sg = { id: 'g-' + Utilities.getUuid().slice(0, 8), cancion: id, titulo: s.titulo, email: t.email, nombre: t.nombre || '', fecha: new Date().toISOString(),
    estado: 'pendiente', nota: String(nota || '').trim().slice(0, 300), lineas: L };
  S.unshift(sg); if (S.length > 500) S.length = 500;
  escribirJson_(datos_(ig), 'sugerencias.json', S);
  return { guardada: false, sugerencia: sg.id };
}

/** Sugerencias pendientes (Dueño y Administrador), con las líneas actuales para comparar. */
function sugerenciasPendientes_(ig) {
  const C = cancioneroConDatos_(ig);
  return sugerencias_(ig).filter(x => x.estado === 'pendiente').map(x => {
    const s = C.find(c => c.id === x.cancion);
    return Object.assign({}, x, { actuales: s ? s.lineas : null, tono: s ? s.tono : '' });
  });
}

function resolverSugerencia_(ig, sid, email, acepta, motivo) {
  const S = sugerencias_(ig), x = S.find(g => g.id === sid);
  if (!x || x.estado !== 'pendiente') throw apiError_('Esa sugerencia ya no está pendiente.', 'no-existe');
  let cancion = null;
  if (acepta) cancion = guardarEnWord_(ig, x.cancion, x.lineas);
  x.estado = acepta ? 'aceptada' : 'rechazada';
  x.revision = { quien: email, fecha: new Date().toISOString(), motivo: String(motivo || '').trim().slice(0, 300) };
  delete x.lineas;   // ya aplicada o descartada: no hace falta guardarla
  escribirJson_(datos_(ig), 'sugerencias.json', S);
  return { id: sid, cancion };
}
