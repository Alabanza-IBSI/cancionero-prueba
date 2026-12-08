// "Pegar todo" (Cargar canción, SPEC §13.2, fase 5): la canción entera pegada → partes del armador.
// Los títulos de parte se reconocen con LAS MISMAS reglas que el conversor de Word (motor/Convertir.js, SPEC §6):
// "[Coro] x2", "[Coro][Repite final]", "Coro:", "CORO", "PRE-CORO", "Inter: G D Em", "INTERLUDIO(2x): G - D",
// "Intro F# - C# x2", "(Coro)", "I)", "II)". pruebas/conversor.test.mjs compara estas funciones con las del motor.
// El texto de cada parte queda tal cual (acordes arriba de la letra); lo convierte textoALineas (js/texto.js).
import { chordy, limpiarPegado } from './texto.js';

// Además de las del motor: los nombres que traen las páginas de acordes (Parte, Estribillo, Ponte, Refrão, "Primera
// parte"…); al armar las partes se pasan a los nuestros (tipoDe, 01-12-2026).
const ORDINAL = 'primera|primeira|primer|primero|segunda|segundo|tercera|terceira|tercer|tercero|cuarta|cuarto|quinta|quinto|sexta|sexto';
const PARTES = '(?:' + ORDINAL + ')\\s+(?:parte|estrofa|verso)|pre[- ]?estribillo|pre[- ]?coro|precoro|post[- ]?coro|interludio|instrumental|estrofa|verso|estribillo|coro|' +
  'pr[eé][- ]?refr[aã]o|interlude|solo|riff|refr[aã]o|refrain|puente|ponte|introducci[oó]n|introdu[cç][aã]o|intro|inter|final|parte|tag|chorus|verse|bridge|outro';
const LIBRE_RE = new RegExp('^((?:' + PARTES + ')(?:\\s*(?:\\d+|[IVX]+)\\b)?)\\b\\s*(.*)$', 'i');
const VECES_RE = /^(?:[xX×]\s*(\d+)|\(\s*(\d+)\s*[xX×]\s*\)|\(\s*[xX×]\s*(\d+)\s*\))\s*/;
const LAB_RE = /^\s*((?:\[[^\]]+\]:?\s*(?:[xX×]\d+)?\s*)+)/;
const ROMANOS = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };

/** "[Coro] x2 [Puente 2a] [x2]" → ["Coro x2", "Puente 2a x2"] (labels_ del motor). */
export function etiquetas(s) {
  const out = [], re = /\[([^\]]+)\]:?\s*(?:[xX×](\d+))?/g; let m;
  while ((m = re.exec(s))) {
    const v = (m[1] + (m[2] ? ' x' + m[2] : '')).trim(), n = /^[xX×]\s*(\d+)$/.exec(v);
    if (n && out.length) out[out.length - 1] += ' x' + n[1]; else out.push(v);
  }
  return out;
}
function acordesSueltos(t) {
  const x = t.replace(/(^|[\s\-–])\/+/g, '$1 ').replace(/\/+(?=$|[\s\-–])/g, ' ');
  return /\S/.test(x) && chordy(x);
}
/** Título con acordes y las veces al final: "Intro F# - C# x2" → { v: "Intro x2", ch } (titAcordes_ del motor). */
export function tituloConAcordes(v) {
  const m = LIBRE_RE.exec(v.trim()); if (!m) return null;
  let head = m[1].replace(/\s+/g, ' '); const r = m[2].trim();
  const vf = /\s+(?:[xX×]\s*(\d+)|\(\s*(\d+)\s*[xX×]\s*\)|\(\s*[xX×]\s*(\d+)\s*\))$/.exec(r); if (!vf) return null;
  const ch = r.slice(0, vf.index).trim();
  if (!acordesSueltos(ch) || ch.replace(/[()[\]{}]/g, '').split(/[\s\-–|/]+/).filter(Boolean).length < 2) return null;
  if (head === head.toUpperCase()) head = head.charAt(0) + head.slice(1).toLowerCase();
  return { v: head + ' x' + (vf[1] || vf[2] || vf[3]), ch };
}
/** Título sin corchetes ("Coro:", "CORO", "Inter: G D"): { v, ch? } o null (tituloLibre_ del motor). */
export function tituloLibre(s) {
  const m = LIBRE_RE.exec(s.trim()); if (!m) return null;
  let head = m[1].replace(/\s+/g, ' '), r = m[2].trim(), veces = '';
  const v0 = VECES_RE.exec(r); if (v0) { veces = v0[1] || v0[2] || v0[3]; r = r.slice(v0[0].length).trim(); }
  const dos = r.startsWith(':'); if (dos) r = r.slice(1).trim();
  const v1 = VECES_RE.exec(r); if (v1) { veces = v1[1] || v1[2] || v1[3]; r = r.slice(v1[0].length).trim(); }
  if (head === head.toUpperCase()) head = head.charAt(0) + head.slice(1).toLowerCase();
  const nombre = head + (veces ? ' x' + veces : '');
  if (!r) return { v: nombre };
  if (acordesSueltos(r)) return { v: nombre, ch: r };
  const ta = !veces && tituloConAcordes(s.trim()); if (ta) return ta;
  if (dos || /^\(.*\)$/.test(r)) return { v: nombre + ' ' + r };
  return null;
}
/** "(Coro)" solo en un renglón, o "I)", "II)" (tituloSuelto_ del motor). prevTitulo: el renglón anterior era un título. */
export function tituloSuelto(s, prevTitulo) {
  const r = /^([IVX]+)\)$/.exec(s.trim());
  if (r && ROMANOS[r[1]]) return { v: 'Estrofa ' + ROMANOS[r[1]] };
  const m = new RegExp('^\\(\\s*((?:' + PARTES + ')(?:\\s*\\d+)?)\\s*\\)$', 'i').exec(s.trim());
  if (!m || prevTitulo) return null;
  const h = m[1].replace(/\s+/g, ' ');
  return { v: h.charAt(0).toUpperCase() + h.slice(1).toLowerCase() };
}

// Tipo del armador según el nombre del título. Nombres unificados (pedido por Lautaro, 01-12-2026): usamos Estrofa y
// Coro. Parte / Verso / Verse / "Primera parte" → Estrofa; Estribillo / Chorus / Refrão → Coro; Pre-estribillo /
// Pre-coro → Precoro; Ponte / Bridge → Puente; Introducción → Intro; Interludio → Inter; Outro → Final. El número lo
// pone la numeración automática (Estrofa 1, Estrofa 2…). Lo demás (Tag, "Coro (Dm)") queda tal cual, como Otro.
const TIPOS = [[/^pre ?(coro|estribillo|chorus|refrao)$/, 'Precoro'], [/^(coro|estribillo|chorus|refrao|refrain)$/, 'Coro'],
  [/^(estrofa|verso|verse|parte)$/, 'Estrofa'], [/^(puente|ponte|bridge)$/, 'Puente'], [/^(interludio|inter|interlude|instrumental|solo|riff)$/, 'Inter'],
  [/^(intro|introduccion|introducao)$/, 'Intro'], [/^(final|outro)$/, 'Final']];
const ORD_RE = new RegExp('^(?:' + ORDINAL + ') (parte|estrofa|verso)$');
const sinTildes = t => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ç/g, 'c').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
/** "Estribillo 2 x3" → { tipo: 'Coro', nombre: '', rep: 3, base: 'coro' }; con aclaración ("Coro (Dm)") queda como Otro con su nombre. */
function tipoDe(label) {
  const mv = /\s*[xX×]\s*(\d+)\s*$/.exec(label), rep = mv ? Math.max(1, Math.min(99, +mv[1])) : 1;
  const v = (mv ? label.slice(0, mv.index) : label).trim();
  const n = sinTildes(v), sinNum = n.replace(/\s+(\d+[a-z]?|[ivx]+)$/, '');
  if (ORD_RE.test(n)) return { tipo: 'Estrofa', nombre: '', rep, base: 'estrofa' };
  const t = TIPOS.find(([re]) => re.test(sinNum));
  if (t) return { tipo: t[1], nombre: '', rep, base: t[1].toLowerCase() };
  return { tipo: 'Otro', nombre: v, rep, base: v.toLowerCase() };
}
// Para saber si dos partes son la misma se compara solo la letra (sin acordes, mayúsculas ni signos): "Coro" con otros
// acordes o "Día"/"día" sigue siendo el mismo coro (08-12-2026). Sin letra (Intro, Inter), se comparan los acordes.
const soloLetra = t => { const L = t.split('\n').filter(l => l.trim() && !chordy(l));
  return (L.length ? L : t.split('\n')).join(' ').toLowerCase().normalize('NFD').replace(/[^\p{L}\p{N}]+/gu, ''); };
/** Veces que la parte b repite la letra de a (1 = igual, 2 = el coro dos veces seguidas), o 0 si es otra letra. */
function vecesDe(a, b) {
  const x = soloLetra(a), y = soloLetra(b);
  if (!x || y.length % x.length) return 0;
  const k = y.length / x.length; return x.repeat(k) === y ? k : 0;
}

/**
 * Texto pegado → { titulo, tono, partes: [{ tipo, nombre, texto, rep, de? }] } para el armador (sin ids: los pone la app).
 * - Primer renglón "Título [Tono]" (como en los Word): nombre y tono.
 * - Una parte con título y sin contenido, o con el mismo texto que una anterior del mismo tipo, es una repetición de esa.
 * - Lo que va antes del primer título queda en una parte "Letra" (tipo Otro).
 */
export function partirCancion(texto) {
  const R = limpiarPegado(texto).replace(/\r/g, '').replace(/\t/g, '    ').replace(/♭/g, 'b').replace(/♯/g, '#').split('\n');
  let titulo = '', tono = '', i = 0;
  while (i < R.length && !R[i].trim()) i++;
  const m0 = i < R.length && /^\s*([^[\]]*?[^\s[\]][^[\]]*?)\s*\[\s*([A-G][#b]?m?(?:\s*[-–/]\s*[A-G][#b]?m?)*)\s*\]\s*$/.exec(R[i]);
  if (m0 && !LAB_RE.test(R[i])) { titulo = m0[1].trim(); tono = m0[2].replace(/\s+/g, ''); i++; }
  const crudas = []; let cur = null;
  const nueva = (label, ch) => { cur = { label, lineas: ch ? [ch] : [] }; crudas.push(cur); };
  let prevTitulo = false;
  for (; i < R.length; i++) {
    const t = R[i].replace(/\s+$/, ''), s = t.trim();
    if (!s) { if (cur) cur.lineas.push(''); prevTitulo = false; continue; }
    const m = LAB_RE.exec(t);
    if (m) {
      const rest = t.slice(m[0].length), labs = etiquetas(m[1]);
      labs.forEach((l, k) => { const ta = tituloConAcordes(l); nueva(ta ? ta.v : l, ta ? ta.ch : null); if (k < labs.length - 1) cur.vacia = true; });
      if (rest.trim()) cur.lineas.push(' '.repeat(m[0].length) + rest);
      prevTitulo = true; continue;
    }
    const tl = tituloLibre(s) || tituloSuelto(s, prevTitulo);
    if (tl) { nueva(tl.v, tl.ch || null); prevTitulo = true; continue; }
    if (!cur) nueva('Letra', null);
    cur.lineas.push(t); prevTitulo = false;
  }
  const partes = [];
  crudas.forEach(c => {
    while (c.lineas.length && !c.lineas[0].trim()) c.lineas.shift();
    while (c.lineas.length && !c.lineas[c.lineas.length - 1].trim()) c.lineas.pop();
    const tx = c.lineas.join('\n'), td = tipoDe(c.label);
    const p = { tipo: td.tipo, nombre: td.nombre, texto: tx, rep: td.rep };
    // Repetición: sin contenido → la primera anterior con ese nombre; con la misma letra que una anterior del mismo tipo (o
    // esa letra dos veces seguidas: xN) → esa.
    const previas = partes.filter(x => !x.de && x._base === td.base);
    const igual = tx.trim() ? previas.find(x => vecesDe(x.texto, tx)) : previas[0];
    if (igual) { p.rep *= tx.trim() ? vecesDe(igual.texto, tx) : 1; p.de = igual; p.texto = ''; }
    p._base = td.base;
    partes.push(p);
  });
  return { titulo, tono, partes };
}
