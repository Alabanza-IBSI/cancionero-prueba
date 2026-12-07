// Acceso a datos: JSON en Datos/ y la planilla de cada iglesia.
// Reglas con la planilla: solo se LEE Canciones/Registro/Personas; se AGREGAN filas al final de
// Registro y Personas; la pestaña Reuniones la crea y la maneja el motor. Nunca se modifican ni
// borran filas existentes. Antes de la primera escritura se respalda la planilla en Datos/.

// ---------- Caché (CacheService con trozos de 90 KB) ----------
const CACHE_TTL = 6 * 60 * 60;
function cacheGet_(key) {
  const c = CacheService.getScriptCache(), head = c.get(key);
  if (!head) return null;
  if (head.indexOf('chunks:') !== 0) return JSON.parse(head);
  const n = +head.slice(7), keys = []; for (let i = 0; i < n; i++) keys.push(key + ':' + i);
  const parts = c.getAll(keys), out = [];
  for (const k of keys) { if (parts[k] == null) return null; out.push(parts[k]); }
  return JSON.parse(out.join(''));
}
function cachePut_(key, val) {
  const c = CacheService.getScriptCache(), s = JSON.stringify(val), size = 90000;
  if (s.length < size) { c.put(key, s, CACHE_TTL); return; }
  const m = {}; let n = 0;
  for (let i = 0; i < s.length; i += size) m[key + ':' + (n++)] = s.slice(i, i + size);
  c.putAll(m, CACHE_TTL); c.put(key, 'chunks:' + n, CACHE_TTL);
}
function cacheDel_(key) { CacheService.getScriptCache().remove(key); }
const ck_ = (ig, what) => 'v5:' + ig.rootId + ':' + what; // v5: reuniones con las partes al día (28-11-2026)

// ---------- Datos/ ----------
function datos_(ig) {
  if (ig.datosId) { try { return DriveApp.getFolderById(ig.datosId); } catch (e) {} }
  const root = DriveApp.getFolderById(ig.rootId);
  const d = buscarSubcarpeta_(root, 'Datos') || root.createFolder('Datos');
  registrarIglesia_(ig.rootId, { datosId: d.getId() }); ig.datosId = d.getId();
  return d;
}
function subcarpeta_(parent, nombre) { return buscarSubcarpeta_(parent, nombre) || parent.createFolder(nombre); }

function leerJson_(folder, nombre, def) {
  const it = folder.getFilesByName(nombre);
  if (!it.hasNext()) return def;
  try { return JSON.parse(it.next().getBlob().getDataAsString('UTF-8')); } catch (e) { return def; }
}
function escribirJson_(folder, nombre, data) {
  const s = JSON.stringify(data), it = folder.getFilesByName(nombre);
  if (it.hasNext()) it.next().setContent(s);
  else folder.createFile(nombre, s, 'application/json');
}

// ---------- Canciones ----------
function cancionero_(ig) {
  const k = ck_(ig, 'cancionero');
  let c = medir_('cancionero-cache', () => cacheGet_(k));
  if (!c) {
    c = medir_('cancionero-drive', () => leerJson_(datos_(ig), 'cancionero.json', null));
    if (!c) throw apiError_('Todavía no se importaron las canciones de esta iglesia.', 'sin-canciones');
    cachePut_(k, c);
  }
  // Más las canciones cargadas desde la app y publicadas sin revisar (Cargas.js, SPEC §13.3).
  const n = medir_('cargas', () => cancionesCargadas_(ig));
  return n.length ? c.concat(n) : c;
}

// ---------- Planilla ----------
function planilla_(ig) { return SpreadsheetApp.openById(ig.planillaId); }
const norm_ = t => String(t == null ? '' : t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9ñ ]/g, ' ').replace(/\s+/g, ' ').trim();
function col_(headers, re) { return headers.findIndex(h => re.test(norm_(h))); }
const DIAS_ = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
/** "2026-11-29" → "Domingo 29-11-2026" (sin hora ni huso horario). */
function nombreDeFecha_(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); if (!m) return String(iso || '');
  return DIAS_[new Date(+m[1], +m[2] - 1, +m[3]).getDay()] + ' ' + m[3] + '-' + m[2] + '-' + m[1];
}
function isoDe_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'America/Argentina/Buenos_Aires', 'yyyy-MM-dd');
  const s = String(v || '').trim(); let m;
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s))) return m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
  if ((m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s))) return m[1] + '-' + m[2] + '-' + m[3];
  return '';
}

/** Filas de una pestaña como objetos {headers, rows}. */
function tabla_(ss, nombre) {
  const sh = ss.getSheetByName(nombre);
  if (!sh || sh.getLastRow() < 1) return { sh, headers: [], rows: [] };
  const v = sh.getDataRange().getValues();
  return { sh, headers: v[0].map(String), rows: v.slice(1) };
}

/** Mapa título normalizado → id, a partir del cancionero. */
function idPorTitulo_(ig) {
  const m = {};
  try { cancionero_(ig).forEach(s => { const k = norm_(s.titulo); if (!m[k] || s.id.length < m[k].length) m[k] = s.id; m[norm_(s.id)] = s.id; }); } catch (e) {}
  return m;
}

function registro_(ig) {
  const k = ck_(ig, 'registro'); const c = medir_('registro-cache', () => cacheGet_(k)); if (c) return c;
  const t = tabla_(planilla_(ig), 'Registro'), H = t.headers, ids = idPorTitulo_(ig);
  const cF = col_(H, /fecha/), cC = col_(H, /cancion/), cT = col_(H, /tono/), cQ = col_(H, /quien|dirig/), cO = col_(H, /origen/);
  const out = t.rows.filter(r => cC >= 0 && r[cC] !== '').map(r => {
    const raw = String(r[cC]).trim();
    return { f: cF >= 0 ? isoDe_(r[cF]) : '', id: ids[norm_(raw)] || raw, t: cT >= 0 ? String(r[cT]).trim() : '',
             q: cQ >= 0 ? String(r[cQ]).trim() : '', o: cO >= 0 ? String(r[cO]).trim() : '' };
  });
  cachePut_(k, out); return out;
}

function personas_(ig) {
  const k = ck_(ig, 'personas'); const c = cacheGet_(k); if (c) return c;
  const t = tabla_(planilla_(ig), 'Personas'), seen = {}, out = [];
  t.rows.forEach(r => { const n = String(r[0] || '').trim(); if (n && !seen[n.toLowerCase()]) { seen[n.toLowerCase()] = 1; out.push(n); } });
  cachePut_(k, out); return out;
}

// ---------- Reuniones (pestaña creada por el motor) ----------
const REU_HEAD = ['id', 'nombre', 'fecha', 'director', 'clave (sal:hash)', 'canciones (JSON)', 'borrada', 'registrada', 'actualizada', 'historial admin (JSON)'];

function hojaReuniones_(ss, crear) {
  let sh = ss.getSheetByName('Reuniones');
  if (!sh && crear) { sh = ss.insertSheet('Reuniones'); sh.appendRow(REU_HEAD); sh.setFrozenRows(1); }
  return sh;
}
function filaAReunion_(r, i) {
  let canciones = []; try { canciones = JSON.parse(r[5] || '[]'); } catch (e) {}
  // Reuniones guardadas antes de los pid: ids deterministas hasta que se vuelvan a guardar.
  canciones.forEach((it, k) => { if (!it.pid) it.pid = 'i' + k; (it.arr || []).forEach((p, j) => { if (!p.pid) p.pid = it.pid + 'p' + j; }); });
  const fecha = isoDe_(r[2]) || String(r[2]);
  // Reuniones guardadas antes del arreglo: Hojas pudo haber convertido el nombre en fecha.
  const nombre = r[1] instanceof Date ? nombreDeFecha_(isoDe_(r[1]) || fecha) : String(r[1]);
  let historial = []; try { historial = JSON.parse(r[9] || '[]'); } catch (e) {}
  return { _row: i + 2, id: String(r[0]), nombre, fecha, director: String(r[3]),
           clave: String(r[4]), canciones, borrada: !!r[6], registrada: !!r[7], historial };
}
function reunionesTodas_(ig) {
  const sh = hojaReuniones_(planilla_(ig), false);
  if (!sh || sh.getLastRow() < 2) return [];
  const R = sh.getRange(2, 1, sh.getLastRow() - 1, REU_HEAD.length).getValues().map(filaAReunion_).filter(r => r.id);
  return R;
}
const publica_ = r => ({ id: r.id, nombre: r.nombre, fecha: r.fecha, director: r.director, canciones: r.canciones, registrada: r.registrada });

function reuniones_(ig) {
  const k = ck_(ig, 'reuniones'); const c = medir_('reuniones-cache', () => cacheGet_(k)); if (c) return c;
  // Partes al día con la canción de hoy (itemAlDia_ en Tonos.js): solo en lo que se devuelve, la reunión guardada no cambia.
  const songs = {}; try { cancionero_(ig).forEach(s => { songs[s.id] = s; }); } catch (e) {}
  const out = reunionesTodas_(ig).filter(r => !r.borrada).map(publica_)
    .map(r => Object.assign({}, r, { canciones: (r.canciones || []).map(x => itemAlDia_(x, songs)) }));
  cachePut_(k, out); return out;
}

// ---------- Escrituras (siempre dentro de un lock) ----------
function conLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw apiError_('El servidor está ocupado. Probá de nuevo en unos segundos.', 'ocupado');
  try { return fn(); } finally { lock.releaseLock(); }
}

/** Copia de respaldo de la planilla en Datos/Respaldos antes de la primera escritura. */
function respaldar_(ig) {
  if (iglesias_()[ig.rootId].respaldada) return;
  const f = DriveApp.getFileById(ig.planillaId);
  const fecha = Utilities.formatDate(new Date(), 'America/Argentina/Buenos_Aires', 'dd-MM-yyyy HH.mm');
  f.makeCopy('Respaldo ' + f.getName() + ' ' + fecha, subcarpeta_(datos_(ig), 'Respaldos'));
  registrarIglesia_(ig.rootId, { respaldada: true });
}

function agregarPersonas_(ig, nombres) {
  const nuevos = [], ya = personas_(ig).map(n => n.toLowerCase());
  nombres.forEach(n => { n = String(n || '').trim(); if (n && ya.indexOf(n.toLowerCase()) < 0) { ya.push(n.toLowerCase()); nuevos.push(n); } });
  if (!nuevos.length) return;
  respaldar_(ig);
  const sh = planilla_(ig).getSheetByName('Personas');
  if (!sh) throw apiError_('La planilla no tiene la pestaña Personas.', 'planilla');
  sh.getRange(sh.getLastRow() + 1, 1, nuevos.length, 1).setValues(nuevos.map(n => [n]));
  cacheDel_(ck_(ig, 'personas'));
}

function guardarReunion_(ig, r) {
  respaldar_(ig);
  const sh = hojaReuniones_(planilla_(ig), true);
  const fila = [r.id, r.nombre, r.fecha, r.director, r.clave, JSON.stringify(r.canciones || []), r.borrada ? new Date() : '', r.registrada ? 'sí' : '', new Date(), JSON.stringify(r.historial || [])];
  // Hojas creadas antes de la columna del historial: se agrega el encabezado.
  if (sh.getLastColumn() < REU_HEAD.length) sh.getRange(1, REU_HEAD.length).setValue(REU_HEAD[REU_HEAD.length - 1]);
  // Texto plano ANTES de escribir: si no, Hojas convierte "2026-11-29" o "Domingo 29-11-2026" en fecha con hora.
  const fil = r._row || sh.getLastRow() + 1;
  sh.getRange(fil, 1, 1, 4).setNumberFormat('@');
  sh.getRange(fil, 1, 1, fila.length).setValues([fila]);
  if (!r._row) r._row = fil;
  cacheDel_(ck_(ig, 'reuniones'));
}

/** Agrega al final de Registro una fila por canción de la reunión (origen "reunión"). */
function registrarUso_(ig, r) {
  const ss = planilla_(ig), t = tabla_(ss, 'Registro');
  if (!t.sh) throw apiError_('La planilla no tiene la pestaña Registro.', 'planilla');
  const H = t.headers, n = Math.max(H.length, 1);
  const cF = col_(H, /fecha/), cC = col_(H, /cancion/), cT = col_(H, /tono/), cQ = col_(H, /quien|dirig/), cO = col_(H, /origen/);
  const titulo = {}; try { cancionero_(ig).forEach(s => titulo[s.id] = s.titulo); } catch (e) {}
  const usaId = cC >= 0 && /\bid\b/.test(norm_(H[cC]));
  const [y, m, d] = r.fecha.split('-').map(Number);
  const filas = itemsPlanos_(ig, r).map(c => {
    const f = new Array(n).fill('');
    if (cF >= 0) f[cF] = new Date(y, m - 1, d);
    if (cC >= 0) f[cC] = usaId ? c.id : (titulo[c.id] || c.id);
    if (cT >= 0) f[cT] = c.tono; if (cQ >= 0) f[cQ] = c.quien || ''; if (cO >= 0) f[cO] = c.ref;
    return f;
  });
  if (!filas.length) return 0;
  respaldar_(ig);
  t.sh.getRange(t.sh.getLastRow() + 1, 1, filas.length, n).setValues(filas);
  cacheDel_(ck_(ig, 'registro'));
  return filas.length;
}

/** Reuniones cuya fecha ya pasó (hasta ayer) y todavía no están en Registro: se anotan solas,
 *  con la última versión guardada de la lista. Se llama en las lecturas; nunca hace fallar la lectura. */
function anotarPasadas_(ig) { return medir_('pasadas', () => anotarPasadas0_(ig)); }
function anotarPasadas0_(ig) {
  try {
    const hoy = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
    const pend = l => l.filter(r => !r.borrada && !r.registrada && (r.canciones || []).length && r.fecha < hoy);
    if (!pend(reuniones_(ig)).length) return;          // chequeo barato contra la caché
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) return;                    // otro pedido ya lo está haciendo
    try {
      pend(reunionesTodas_(ig)).forEach(r => { registrarUso_(ig, r); r.registrada = true; guardarReunion_(ig, r); });
    } finally { lock.releaseLock(); }
  } catch (e) { console.error(e && e.stack || e); }
}

// ---------- Ítems de reunión: arreglo completo (SPEC §5 "Reuniones") ----------
// Canción: { pid, id, tono, quien, modulante?, desde?, arr: [Parte] }
// Medley:  { pid, tipo: 'medley', nombre, tono, quien, canciones: [{ id, quien }], arr: [Parte] }
// Parte:   { pid, src | nueva, cancion?, label, rep, tono?, mostrar?, lineas?, cambios?, editado?, din?, dinAntes? }
// Nota de la reunión (06-12-2026): { pid, nota } intercalada entre las canciones; no es canción (Registro y Personas la saltean).
// Dinámicas: din = en el título de la parte; dinAntes = renglones antes de la parte; dinFin (en el ítem) = renglones al final.
const LIM_ACORDES_ = { bytes: 20000, lineas: 200, cambios: 30, porMinuto: 30, porPersonaMinuto: 10 };
const nuevoPid_ = () => Math.random().toString(36).slice(2, 9);
const TIPOS_LINEA_ = ['pair', 'ch', 'mix', 'ly', 'blank', 'sec'];

/** Valida líneas con el mismo formato que la canción. Devuelve una copia limpia o lanza error. */
function limpiarLineas_(L) {
  if (!Array.isArray(L)) throw apiError_('Formato de acordes inválido.', 'formato');
  if (L.length > LIM_ACORDES_.lineas || JSON.stringify(L).length > LIM_ACORDES_.bytes) throw apiError_('La parte es demasiado larga.', 'tamano');
  // Marcas de la línea: acordes puente, [ ] (modula), { } (repite) y nota anclada a una palabra (at).
  const marcas = (o, l) => { ['puente', 'modula', 'repite'].forEach(k => { if (l[k]) o[k] = true; }); if (l.at != null) o.at = String(l.at).slice(0, 40); return o; };
  return L.map(l => {
    if (!l || TIPOS_LINEA_.indexOf(l.t) < 0) throw apiError_('Formato de acordes inválido.', 'formato');
    if (l.t === 'pair') {
      if (!Array.isArray(l.segs)) throw apiError_('Formato de acordes inválido.', 'formato');
      const o = { t: 'pair', segs: l.segs.map(sg => [String(sg[0] || '').slice(0, 30), String(sg[1] || '').slice(0, 300)]) };
      return marcas(o, l);
    }
    if (l.t === 'blank') return { t: 'blank' };
    return marcas({ t: l.t, v: String(l.v || '').slice(0, 300) }, l);
  });
}

/** Renglones de dinámica: hasta 20, de 140 caracteres; vacío → undefined. */
function renglonesDin_(L) {
  if (!Array.isArray(L)) return undefined;
  const o = L.map(t => String(t == null ? '' : t).trim().slice(0, 140)).filter(Boolean).slice(0, 20);
  return o.length ? o : undefined;
}
/** Limpia un ítem que manda el director. `previo` (pid → parte guardada) conserva acordes e historial de los músicos. */
function limpiarItem_(x, previo, pidsItems) {
  previo = previo || {};
  const usados = {};
  const parte = a => {
    const p = { label: a.label == null ? null : String(a.label).slice(0, 80), rep: Math.max(1, Math.min(9, +a.rep || 1)) };
    let pid = a.pid ? String(a.pid).slice(0, 20) : '';
    if (!pid || usados[pid]) pid = nuevoPid_();       // sin pid, o duplicada (⧉): parte nueva
    usados[pid] = 1; p.pid = pid;
    if (a.nueva) p.nueva = true; else p.src = a.src == null ? null : +a.src;
    if (a.cancion != null) p.cancion = String(a.cancion);
    if (a.tono) p.tono = String(a.tono).slice(0, 8);
    if (a.mostrar) p.mostrar = true;
    if (a.din) p.din = String(a.din).slice(0, 140);
    const dl = renglonesDin_(a.dinAntes); if (dl) p.dinAntes = dl;
    const ant = a.pid && previo[a.pid];
    // Variante elegida por un músico: se respeta salvo que el director cambie esa misma parte.
    if (ant && ant.variante && String(a.pid) === pid && !p.nueva && (p.src === ant.variante.de || p.src === ant.src)) {
      p.src = ant.src; p.label = ant.label; p.variante = ant.variante;
    }
    if (ant && String(a.pid) === pid) {
      // Parte existente: los acordes los editan los músicos (editarAcordes); el director no los pisa.
      ['lineas', 'cambios', 'editado'].forEach(k => { if (ant[k] != null) p[k] = ant[k]; });
    } else if (a.lineas != null) {
      p.lineas = limpiarLineas_(a.lineas);              // parte nueva, copia (⧉) o "Como la última vez"
    }
    return p;
  };
  let pid = x.pid ? String(x.pid).slice(0, 20) : '';
  if (!pid || (pidsItems && pidsItems[pid])) pid = nuevoPid_();
  if (pidsItems) pidsItems[pid] = 1;
  if (x.nota != null) return { pid, nota: String(x.nota).slice(0, 1000) };
  const arr = Array.isArray(x.arr) ? x.arr.map(parte) : [];
  const fin = renglonesDin_(x.dinFin);
  const desde = x.desde ? String(x.desde).slice(0, 60) : undefined;
  if (x.tipo === 'medley') {
    const canciones = (Array.isArray(x.canciones) ? x.canciones : []).filter(c => c && c.id).map(c => ({ id: String(c.id), quien: String(c.quien || '') }));
    if (canciones.length < 2) throw apiError_('Un medley necesita al menos 2 canciones.', 'formato');
    const m = { pid, tipo: 'medley', nombre: String(x.nombre || ''), tono: String(x.tono || ''), quien: String(x.quien || ''), canciones, arr };
    if (fin) m.dinFin = fin;
    return m;
  }
  const o = { pid, id: String(x.id), tono: String(x.tono || ''), quien: String(x.quien || ''), arr };
  if (fin) o.dinFin = fin;
  if (x.modulante != null) o.modulante = !!x.modulante;
  if (desde) o.desde = desde;
  return o;
}

/** pid → parte, de todas las partes guardadas de una reunión. */
function partesPorPid_(r) {
  const m = {}; (r.canciones || []).forEach(it => (it.arr || []).forEach(p => { if (p.pid) m[p.pid] = p; })); return m;
}

/** Edición de acordes de una parte por un músico (sin clave). lineas null = volver a la base. */
function editarAcordes_(ig, r, itemPid, partePid, lineas, quien) {
  // Cambios del ensayo: solo de esta reunión, sin nombre ni clave (SPEC §7). Queda la fecha en el historial.
  const cache = CacheService.getScriptCache(), min = Math.floor(Date.now() / 60000);
  const k1 = 'acordes:' + ig.rootId + ':' + min, n1 = +(cache.get(k1) || 0);
  if (n1 >= LIM_ACORDES_.porMinuto) throw apiError_('Demasiadas ediciones seguidas. Esperá un minuto.', 'limite');
  const it = (r.canciones || []).find(x => x.pid === itemPid);
  // Ítem en el orden original (arr vacío): se materializa el arreglo base, con pids, para poder editar una parte.
  if (it && !(it.arr || []).length && it.tipo !== 'medley') {
    const s = cancionero_(ig).find(x => x.id === it.id);
    if (s) it.arr = arrBase_(s).map((p, j) => Object.assign({ pid: it.pid + 'p' + j }, p));
  }
  const p = it && (it.arr || []).find(x => x.pid === partePid);
  if (!p) throw apiError_('Esa parte ya no está en la reunión. Recargá.', 'no-existe');
  const nuevas = lineas == null ? null : limpiarLineas_(lineas);
  if (nuevas == null && p.nueva) throw apiError_('Una parte nueva no tiene versión base.', 'formato');
  const fecha = new Date().toISOString();
  // La versión anterior queda en el historial (gana el último guardado; lo anterior se puede restaurar).
  p.cambios = [{ quien: p.editado ? p.editado.quien : '', fecha: p.editado ? p.editado.fecha : '', lineas: p.lineas == null ? null : p.lineas }]
    .concat(p.cambios || []).slice(0, LIM_ACORDES_.cambios);
  if (nuevas == null) delete p.lineas; else p.lineas = nuevas;
  p.editado = { fecha };
  guardarReunion_(ig, r);
  cache.put(k1, String(n1 + 1), 120);
  return p;
}

/** Otra variante de una parte (misma letra, otros acordes), elegida por un músico (sin clave ni nombre; queda la fecha). */
function elegirVariante_(ig, r, itemPid, partePid, src, label) {
  src = +src; if (!(src >= 0 && src < 500)) throw apiError_('Variante inválida.', 'formato');
  const cache = CacheService.getScriptCache(), min = Math.floor(Date.now() / 60000);
  const k1 = 'acordes:' + ig.rootId + ':' + min, n1 = +(cache.get(k1) || 0);
  if (n1 >= LIM_ACORDES_.porMinuto) throw apiError_('Demasiados cambios seguidos. Esperá un minuto.', 'limite');
  const it = (r.canciones || []).find(x => x.pid === itemPid);
  const p = it && (it.arr || []).find(x => x.pid === partePid);
  if (!p || p.nueva) throw apiError_('Esa parte ya no está en la reunión. Recargá.', 'no-existe');
  const de = p.variante ? p.variante.de : p.src;
  // Los acordes editados eran de la otra variante: quedan en el historial.
  if (p.lineas != null) { p.cambios = [{ quien: p.editado ? p.editado.quien : '', fecha: p.editado ? p.editado.fecha : '', lineas: p.lineas }].concat(p.cambios || []).slice(0, LIM_ACORDES_.cambios); delete p.lineas; delete p.editado; }
  p.src = src; p.label = label == null ? null : String(label).slice(0, 80);
  if (src === de) delete p.variante; else p.variante = { de: de, fecha: new Date().toISOString() };
  guardarReunion_(ig, r);
  cache.put(k1, String(n1 + 1), 120);
  return p;
}

/** Filas para Registro y Personas: { id, quien, tono: 'G→Ab→A', ref } (cada canción de un medley por separado). */
function itemsPlanos_(ig, r) {
  const songs = {}; try { cancionero_(ig).forEach(s => { songs[s.id] = s; }); } catch (e) {}
  const out = [];
  (r.canciones || []).forEach(x => {
    if (x.nota != null) return;                          // nota de la reunión: no es canción
    let tt;
    try { tt = tonosTocados_(itemAlDia_(x, songs), songs); }
    catch (e) { tt = (x.tipo === 'medley' ? x.canciones : [x]).map(c => ({ id: c.id, quien: c.quien || x.quien, tonos: [x.tono] })); }
    tt.forEach(t => out.push({ id: t.id, quien: t.quien, tono: t.tonos.filter(Boolean).join('→'), ref: 'reunión ' + r.id + '#' + (x.pid || '') }));
  });
  return out;
}

// ---------- Datos de cada canción editados por los músicos (Datos/datos-canciones.json) ----------
// { [id]: { interprete?, tonoOriginal?, bpm?, cambios: [{ campo, antes, despues, quien, fecha }] } }
// Se aplican encima del cancionero importado (sin reimportar). Vacío: lo completa cualquiera; con valor: solo el admin (SPEC §5).
// link (YouTube) y spotify: v126 / motor @69, desde la ficha de la canción; ganan sobre la columna Link de la planilla.
const CAMPOS_DATOS_ = ['interprete', 'tonoOriginal', 'bpm', 'link', 'spotify'];
function datosCanciones_(ig) {
  const k = ck_(ig, 'datos-canciones');
  let d = cacheGet_(k); if (d) return d;
  d = leerJson_(datos_(ig), 'datos-canciones.json', {}); cachePut_(k, d); return d;
}
function conDatos_(s, d) {
  const x = d && d[s.id]; if (!x) return s;
  const o = Object.assign({}, s);
  CAMPOS_DATOS_.forEach(c => { if (x[c] !== undefined) o[c] = x[c]; });
  o.datosCambios = x.cambios || [];
  // Dueño de cada link (Links.js): a la app va un hash corto, nunca el email.
  if (x.duenos) { const L = {}; Object.keys(x.duenos).forEach(c => { const u = x.duenos[c]; if (u && u.e) L[c] = { h: hashCuenta_(u.e), n: u.n || '' }; }); if (Object.keys(L).length) o.linkDe = L; }
  return o;
}
// "Actualizar" (fresco) vuelve a leer también los datos de la app (datos-canciones.json), no solo la planilla.
function cancioneroConDatos_(ig, fresco) { if (fresco) cacheDel_(ck_(ig, 'datos-canciones')); const d = medir_('datos', () => datosCanciones_(ig)); const c = cancionero_(ig), P = datosPlanilla_(ig, fresco);
  const N = novedades_(ig);
  return medir_('mezclar', () => conPlanilla_(c.map(s => conDatos_(s, d)), P).map(s => N[s.id] ? Object.assign({}, s, { nov: N[s.id] }) : s)); }

// ---------- Novedades del Inicio (07-12-2026, app v160) ----------
// Canciones nuevas (carga aprobada o Word nuevo) o actualizadas (corregidas, editadas, Word cambiado) en los últimos
// 3 días, iguales para todos. A cada canción le llega { tipo: 'nueva'|'actualizada', f: ISO } en "nov".
const NOV_DIAS_ = 3;
function novedadesLista_(ig) {
  const lim = Date.now() - NOV_DIAS_ * 864e5;
  return leerJson_(datos_(ig), 'novedades.json', []).filter(x => Date.parse(x.f) > lim);
}
function novedades_(ig) {
  const k = ck_(ig, 'novedades'); let N = cacheGet_(k);
  if (!N) { N = {}; novedadesLista_(ig).forEach(x => { if (!N[x.id]) N[x.id] = { tipo: x.tipo, f: x.f }; }); cachePut_(k, N); }
  return N;
}
/** Anota una novedad (la más nueva va primero). Una canción nueva que después se corrige sigue siendo "nueva". */
function anotarNovedad_(ig, id, tipo) {
  if (!id) return;
  try {
    const L = novedadesLista_(ig), prev = L.find(x => x.id === id);
    const n = [{ id, tipo: prev && prev.tipo === 'nueva' ? 'nueva' : tipo, f: new Date().toISOString() }].concat(L.filter(x => x.id !== id)).slice(0, 50);
    escribirJson_(datos_(ig), 'novedades.json', n); cacheDel_(ck_(ig, 'novedades'));
  } catch (e) { /* una novedad que no se anota no frena lo que se estaba guardando */ }
}

// ---------- Datos de la planilla (pestaña Canciones) ----------
// Se leen al pedir las canciones, con 10 minutos de caché (antes 1; 29-11-2026): no hace falta reimportar (SPEC §5, 28-11-2026).
// "Actualizar" en la app pide las canciones con fresco=1 y la planilla se vuelve a leer en ese momento.
// - Intérprete: manda la planilla, sobre correcciones.json, datos-canciones.json y el nombre del Word.
// - Tono original: completa el dato si la app no lo tiene (lo cargado en la app gana).
// - BPM: completa el dato si la app no lo tiene (sin columna Confianza desde el 05-12-2026: cualquier BPM de la fila cuenta).
// Las columnas se buscan por el nombre del encabezado, no por posición.
// Vacío o "-": no cuenta.
/** Filas de la pestaña Canciones. Los encabezados no siempre están en la fila 1 (arriba va "Ver tonos de:"). */
function filasCanciones_(ig) {
  const sh = planilla_(ig).getSheetByName('Canciones');
  if (!sh || sh.getLastRow() < 1) return { headers: [], rows: [] };
  const v = sh.getDataRange().getValues();
  let h = v.slice(0, 10).findIndex(r => r.some(x => /^(cancion|titulo)$/.test(norm_(x))));
  if (h < 0) h = 0;
  return { headers: v[h].map(String), rows: v.slice(h + 1) };
}
const PLANILLA_TTL_ = 600;
const TONO_ORIG_ = /^[A-G][#b]?m?(\s*[-–]\s*[A-G][#b]?m?)*$/;
/** { nombre de fila normalizado: { i?: intérprete, t?: tono original, b?: BPM } } con las filas que traen algún dato. */
function datosPlanilla_(ig, fresco) {
  const k = ck_(ig, 'planilla-datos'), c = CacheService.getScriptCache(), v = fresco ? null : medir_('planilla-cache', () => c.get(k));
  if (v) return JSON.parse(v);
  const out = {};
  try {
    const t = medir_('planilla-leer', () => filasCanciones_(ig)), H = t.headers, cT = col_(H, /cancion|titulo|nombre/), cI = col_(H, /interprete|artista|autor/),
          cK = col_(H, /tono original/), cB = col_(H, /bpm/), cL = col_(H, /^link$|^enlace$/);
    if (cT >= 0) t.rows.forEach(r => {
      const n = norm_(r[cT]); if (!n) return;
      const x = {}, i = cI >= 0 ? String(r[cI]).trim() : '', to = cK >= 0 ? String(r[cK]).trim() : '', b = cB >= 0 ? +r[cB] : 0;
      if (i && i !== '-') x.i = i.slice(0, 200);
      if (to && TONO_ORIG_.test(to)) x.t = to.replace(/\s*[-–]\s*/g, '-');
      if (b >= 20 && b <= 400) x.b = Math.round(b);
      // Link para escuchar (30-11-2026): solo YouTube / YouTube Music; si no es válido, no se manda.
      // En la misma celda pueden ir YouTube y Spotify (separados por espacio o renglón): cada uno va aparte.
      const ls = cL >= 0 ? String(r[cL] || '').split(/\s+/) : [];
      const l = ls.map(linkYoutube_).find(Boolean), sp = ls.map(linkSpotify_).find(Boolean);
      if (l) x.l = l; if (sp) x.sp = sp;
      if (!Object.keys(x).length) return;
      // Varias filas con el mismo nombre (05-12-2026, SPEC §0): otro intérprete = otra versión del mismo Word (va en
      // "otras"); mismo intérprete o sin intérprete = la misma versión (completa lo que le falta).
      const y = out[n]; if (!y) { out[n] = x; return; }
      const cl = v => norm_(v || '').replace(/ /g, ''), igual = [y].concat(y.otras || []).find(v => !x.i || !v.i || cl(v.i) === cl(x.i));
      if (igual) Object.keys(x).forEach(c => { if (igual[c] == null) igual[c] = x[c]; });
      else (y.otras = y.otras || []).push(x);
    });
  } catch (e) { return {}; }
  try { c.put(k, JSON.stringify(out), PLANILLA_TTL_); } catch (e) {}
  return out;
}
/**
 * Cada fila va al Word que nombra: con el nombre completo ("Jesús en el centro [C]") o sin el tono ni una
 * revisión "vN" al final ("Tus cuerdas de amor (Julio)", que alcanza a todos sus tonos). Si una fila cae en Word que hoy tienen
 * intérpretes distintos, no se aplica: no sabe cuál es y se perdería una versión.
 */
/** Link de Spotify válido (canción, álbum o lista en open.spotify.com), o ''. */
function linkSpotify_(v) {
  const t = String(v == null ? '' : v).trim();
  return /^https:\/\/open\.spotify\.com\/(intl-[a-z-]+\/)?(track|album|playlist)\/[A-Za-z0-9]{22}([?#][\w=&%.:-]*)?$/.test(t) ? t.slice(0, 300) : '';
}
/** Link de YouTube válido (watch, youtu.be, shorts, live o YouTube Music), o ''. */
function linkYoutube_(v) {
  const t = String(v == null ? '' : v).trim();
  return /^https?:\/\/(www\.|m\.|music\.)?(youtube\.com\/(watch\?v=|shorts\/|live\/)|youtu\.be\/)[\w-]{11}([?&#][\w=&%.-]*)?$/.test(t) ? t.slice(0, 300) : '';
}
function conPlanilla_(songs, P) {
  if (!P || !Object.keys(P).length) return songs;
  const word = s => String(s.fuente || '').replace(/\.docx$/i, '');
  const porFila = {}, fila = {};
  songs.forEach(s => {
    // Sin el tono, y sin una revisión al final ("Desde mi interior [C] v2" usa la fila "Desde mi interior").
    const k = [norm_(word(s)), norm_(word(s).replace(/\[[^\]]*\]/g, ' ').replace(/\s+v\d+\s*$/i, ''))].find(x => x && P[x]);
    if (k) { fila[s.id] = k; (porFila[k] = porFila[k] || []).push(s); }
  });
  const clave = x => norm_(x).replace(/ /g, '');
  const ambigua = {};
  Object.keys(porFila).forEach(k => {
    const d = {}; porFila[k].forEach(s => { if (s.interprete && s.interprete !== '-') d[clave(s.interprete)] = 1; });
    if (Object.keys(d).length > 1) ambigua[k] = 1;
  });
  return songs.map(s => {
    const k = fila[s.id]; if (!k || ambigua[k]) return s;
    const x = P[k], o = Object.assign({}, s);
    if (x.i) { o.interprete = x.i; o.interpreteDePlanilla = true; }
    if (x.t && !s.tonoOriginal) o.tonoOriginal = x.t;
    if (x.b && !s.bpm) o.bpm = x.b;
    if (x.l && !s.link) o.link = x.l;          // lo cargado en la app gana sobre la planilla
    if (x.sp && !s.spotify) o.spotify = x.sp;
    // Otras versiones de la planilla que abren este mismo Word: la app muestra una fila por versión.
    if (x.otras) o.versiones = x.otras.map(v => ({ interprete: v.i || '', tonoOriginal: v.t || '', bpm: v.b || null, link: v.l || '', spotify: v.sp || '' }));
    return o;
  });
}

// cuenta: { email, nombre } de la sesión de Google (cualquier rol), para los links. opt: { duenio, permitido } al aceptar un pedido.
function editarDatos_(ig, id, campos, admin, cuenta, opt) {
  opt = opt || {};
  const cache = CacheService.getScriptCache(), min = Math.floor(Date.now() / 60000);
  const k1 = 'datos:' + ig.rootId + ':' + min, n1 = +(cache.get(k1) || 0);
  if (n1 >= LIM_ACORDES_.porMinuto) throw apiError_('Demasiados cambios seguidos. Esperá un minuto.', 'limite');
  const base = cancionero_(ig).find(s => s.id === id);
  if (!base) throw apiError_('No existe esa canción.', 'no-existe');
  const d = leerJson_(datos_(ig), 'datos-canciones.json', {});
  let P = datosPlanilla_(ig); const vista = () => conPlanilla_(cancionero_(ig).map(s => conDatos_(s, d)), P).find(s => s.id === id);
  // Una versión de la planilla (otra fila del mismo nombre, mismo Word): sus datos están solo en su fila (Planilla.js).
  if (opt.version) {
    if (!admin || !ig.prueba) throw apiError_('Los datos de esta versión se cambian en la planilla (pestaña Canciones).', 'planilla');
    const val = {}; CAMPOS_DATOS_.forEach(c => { if (!campos || !(c in campos)) return; let v = campos[c];
      if (c === 'bpm') { v = v === '' || v == null ? null : Math.round(+v); if (v != null && !(v >= 20 && v <= 400)) throw apiError_('BPM inválido (20 a 400).', 'formato'); }
      else if (esCampoLink_(c)) v = linkValido_(c, v); else v = String(v == null ? '' : v).trim().slice(0, 80);
      val[c] = v; });
    try { escribirEnPlanilla_(ig, base, val, String(opt.version)); }
    catch (e) { throw apiError_('No se pudo guardar en la planilla: ' + (e && e.message || e), 'planilla'); }
    P = datosPlanilla_(ig, true); return vista();
  }
  // Con la planilla alimentada por la app (prueba), el Dueño o un Administrador cambia también el intérprete que vino de ahí.
  if (campos && 'interprete' in campos && !(admin && ig.prueba) && vista().interpreteDePlanilla)
    throw apiError_('El intérprete de esta canción se cambia en la planilla (pestaña Canciones).', 'planilla');
  const x = d[id] || { cambios: [] }, actual = conDatos_(base, d), fecha = new Date().toISOString(), avisos = [], aPlanilla = {};
  let n = 0; const revisar = [];
  CAMPOS_DATOS_.forEach(c => {
    if (!campos || !(c in campos)) return;
    let v = campos[c];
    if (c === 'bpm') { v = v === '' || v == null ? null : Math.round(+v); if (v != null && !(v >= 20 && v <= 400)) throw apiError_('BPM inválido (20 a 400).', 'formato'); }
    else if (esCampoLink_(c)) v = linkValido_(c, v);
    else v = String(v == null ? '' : v).trim().slice(0, 80);
    const a0 = c === 'link' || c === 'spotify' ? (vista() || {})[c] : actual[c];   // el link puede venir de la planilla
    const antes = a0 == null || a0 === '-' ? (c === 'bpm' ? null : '') : a0;
    if (v === antes) return;
    const dueAntes = (x.duenos || {})[c] || null;
    if (esCampoLink_(c)) {
      // Links (Links.js): con sesión de Google; con valor, solo quien lo cargó o un admin. Los demás piden el cambio.
      if (!cuenta) throw apiError_('Para cargar un link, iniciá sesión con Google (en Ajustes).', 'cuenta');
      const due = (x.duenos || {})[c];
      if (antes !== '' && !admin && !opt.permitido && !(due && due.e === cuenta.email))
        throw apiError_('Ese link lo cargó otra persona: podés pedir que lo cambien.', 'ajeno');
      x.duenos = x.duenos || {};
      if (v) x.duenos[c] = opt.duenio || { e: cuenta.email, n: cuenta.nombre || '' }; else delete x.duenos[c];
    }
    // Un dato vacío lo completa cualquiera; uno que ya tiene valor, solo el admin (SPEC §5).
    // Un Usuario corrige su propio dato que sigue en Revisiones pendientes (05-12-2026): reemplaza a la pendiente.
    else if (antes !== '' && antes != null && !admin && !propioPendiente_(ig, id, c, cuenta, opt.autor, antes)) throw apiError_('Ese dato ya está cargado: solo el admin lo puede cambiar.', 'admin');
    if (!admin && !opt.permitido) revisar.push({ campo: c, antes, valor: v, habia: c in x, previo: x[c], duenoPrevio: dueAntes });
    x[c] = v; x.cambios = [{ campo: c, antes, despues: v, fecha, admin: admin || null, quien: esCampoLink_(c) ? (cuenta.nombre || '') : undefined }].concat(x.cambios || []).slice(0, LIM_ACORDES_.cambios);
    if (antes !== '' && antes != null && admin && rolDe_(ig, admin) === 'admin') avisos.push({ campo: c, antes, despues: v });
    if (admin) aPlanilla[c] = v;   // Dueño/Admin (o un pedido que aprueban): va a la planilla. Un Usuario: queda solo en la app.
    n++;
  });
  if (!n) return vista();
  d[id] = x; escribirJson_(datos_(ig), 'datos-canciones.json', d);
  // Un Administrador cambió un dato que ya tenía valor: aviso al Dueño (SPEC §13.1).
  avisos.forEach(a => agregarAviso_(ig, Object.assign({ quien: admin, que: 'dato', cancion: id, titulo: base.titulo }, a)));
  cacheDel_(ck_(ig, 'datos-canciones'));
  cache.put(k1, String(n1 + 1), 120);
  // Lo que carga un Usuario se ve al instante, pero queda en Revisiones pendientes (05-12-2026, Planilla.js).
  if (revisar.length) datoARevisar_(ig, base, revisar, cuenta, opt.autor);
  if (Object.keys(aPlanilla).length && ig.prueba) { alimentarPlanilla_(ig, base, aPlanilla, admin); P = datosPlanilla_(ig, true); }
  return vista();
}

/** ¿El valor actual de ese campo es un dato de esta cuenta que sigue en Revisiones pendientes? */
// shortcut: sin cuenta, 'autor' es una marca del dispositivo (localStorage), falsificable; alcanza porque solo toca un dato propio sin aprobar.
function propioPendiente_(ig, id, c, cuenta, autor, actual) {
  const email = cuenta && cuenta.email;
  if (!email && !autor) return false;
  return pedidos_(ig).some(p => p.tipo === 'dato' && !p.resuelto && p.cancion === id && p.campo === c && String(p.valor) === String(actual)
    && ((email && p.quien === email) || (autor && p.autor === autor)));
}
