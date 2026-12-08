// Cargar canción (prueba-cargar): limpia lo copiado de La Cuerda, Cifra Club y Ultimate Guitar antes de "Pegar todo".
// No busca nada en esos sitios: trabaja solo con el texto que trae la persona. Es conservador: lo que no reconoce como
// basura del sitio queda, y todo lo que saca vuelve en `quitado` para mostrarlo ("Saqué N renglones (ver)").
// Ejemplos reales en referencia/ejemplos-cargar/ y pruebas/limpiar.test.mjs.
import { chordy, limpiarPegado } from './texto.js';
import { tituloLibre } from './pegar.js';

const SECCION = /^\s*\[(intro|verse|verso|chorus|coro|estribillo|bridge|puente|pre[- ]?chorus|pre[- ]?coro|pr[eé][- ]?refr[aã]o|refr[aã]o|primera parte|segunda parte|tercera parte|primeira parte|segunda parte|terceira parte|parte \d+|solo|riff|instrumental|interlude|interludio|outro|final|tag|ponte|refrain)\b[^\]]*\]/i;
const TONO_RE = /^\s*(?:tono|tom|key|tonalidad)\s*:\s*([A-G][#b]?m?)\s*$/i;
const CAPO_RE = /^\s*(?:capo|ceja|cejilla)\s*:?\s*(\d{1,2})\s*(?:º|°|ª|st|nd|rd|th)?\s*(?:traste|fret|casa)?\s*$/i;
const BPM_RE = /^\s*(\d{2,3})\s*bpm\s*$/i;
// Pie de página: desde acá hasta el final no hay canción.
const PIE = /^\s*(este fichero es trabajo propio|valora esta tablatura|rate this tab|mostrar comentarios|otras canciones de inter[eé]s|© ?lacuerda|composi[cç][aã]o de|colabora[cç][aã]o e revis[aã]o)/i;
// Renglones del sitio que pueden aparecer en el medio de la canción.
const RUIDO = [
  /^\s*page \d+\s*\/\s*\d+\s*$/i,                                   // Ultimate Guitar al imprimir/copiar: "Page 1/4"
  /^\s*(?:https?:\/\/|www\.)\S+\s*$/i,                               // links sueltos
  /^\s*(?:afina[cç][aã]o|afinaci[oó]n|tuning|sintonizaci[oó]n)\s*:.*$/i,
  /^\s*(?:capo|ceja|cejilla)\b.*$/i,
  /^\s*\d{2,3}\s*bpm\s*$/i,
  /^\s*\[\/?tab\b[^\]]*\]\s*$/i,                                     // "[tab]", "[Tab - Riff]"
  /^\s*parte \d+ de \d+\s*$/i,                                       // Cifra Club, entre tablaturas
];
// Tablatura: "e|---0---2--|" o "E|-----". Diagramas: "x32010", "320003".
const TAB = /^\s*[a-gA-G][#b]?\s*\|[-\d|hpbrx/\\~^().*\s]*-[-\d|hpbrx/\\~^().*\s]*\|?\s*$/;
// Marcas dentro de un renglón de acordes: dónde empieza un riff, un solo, etc.
const MARCA = /(?<=^|\s)(?:riff|solo|intro|inter|instrumental|tag|break)(?:\s*\d+)?(?=\s|$)/gi;
const DIAGRAMA =/^\s*[x0-9]{6}\s*$/i;

/**
 * Texto copiado de una página de acordes → { texto, titulo, interprete, tono, capo, bpm, quitado: [renglones] }.
 * `tono` es el que figura en la página (forma de los acordes); con capo, el que suena es tono + capo (lo decide la app).
 */
export function limpiarSitio(entrada) {
  let L = limpiarPegado(entrada).replace(/\r/g, '').replace(/\[ch\]([^[]*)\[\/ch\]/gi, '$1').split('\n').map(l => l.replace(/\s+$/, ''));
  const quitado = [], out = { titulo: '', interprete: '', tono: '', capo: 0, bpm: '' };
  const sacar = l => { if (l.trim()) quitado.push(l.trim()); };

  // 1. Pie de página.
  const pie = L.findIndex(l => PIE.test(l));
  if (pie >= 0) { let p = pie; if (p > 0 && /^\s*X\s*$/.test(L[p - 1])) p--; L.slice(p).forEach(sacar); L = L.slice(0, p); }

  // 2. Datos sueltos en cualquier parte (Tono/Tom/Key, Capo/Ceja, bpm).
  L.forEach(l => {
    let m;
    if (!out.tono && (m = TONO_RE.exec(l))) out.tono = m[1];
    if (!out.capo && (m = CAPO_RE.exec(l))) out.capo = +m[1];
    if (!out.bpm && (m = BPM_RE.exec(l))) out.bpm = m[1];
  });

  // 3. Dónde empieza la canción: el primer título de parte entre corchetes; si no hay, el primer título suelto
  //    ("INTRO: Bb Eb", "CORO:", "// VERSO") o el primer renglón de acordes seguido de letra.
  const sinBarras = l => l.replace(/^\s*\/\/\s*/, '');
  let ini = L.findIndex(l => SECCION.test(l));
  if (ini < 0) ini = L.findIndex((l, i) => tituloLibre(sinBarras(l).trim()) ||
    (l.trim() && chordy(l) && L[i + 1] && L[i + 1].trim() && !chordy(L[i + 1])));
  if (ini < 0) ini = 0;
  // El encabezado solo se saca si es de un sitio (si no, puede ser letra sin acordes, o "Título [G]" como en los Word).
  const nv = L.slice(0, ini).map(l => l.trim()).filter(Boolean);
  const ug = nv.map(l => /^(.+?)\s+(?:acordes|chords|tab|tabs|ukulele)\s+(?:por|by|de)\s+(.+)$/i.exec(l)).find(Boolean);
  const nota = nv.findIndex(l => /^(?:N\/A|\d+(?:[.,]\d+)?(?:\/10)?)\s*\(\d+\)/.test(l));   // La Cuerda: "N/A (0)…" o "8.16/10 (31)" debajo del intérprete
  const sitio = ug || nota >= 0 || nv.some(l => TONO_RE.test(l) || /^(acordes|chords|patr[oó]n de rasgueo|rasgueo|strumming pattern|mostrar\/ocultar men[uú])$/i.test(l));
  if (!sitio) ini = 0;
  const cab = L.slice(0, ini), cuerpo = L.slice(ini);

  // 4. Título e intérprete del encabezado.
  if (!sitio) { /* letra o formato Word: sin título del sitio */ }
  else if (ug) { out.titulo = ug[1]; out.interprete = ug[2]; }
  else if (nota >= 2) { out.titulo = nv[nota - 2]; out.interprete = nv[nota - 1]; }
  else {
    // Cifra Club ("Copiar acordes"): título, intérprete y "Tono: X". Solo si el encabezado es así de corto.
    const resto = nv.filter(l => !TONO_RE.test(l) && !CAPO_RE.test(l) && !BPM_RE.test(l));
    if (resto.length && resto.length <= 2 && !resto.some(l => chordy(l))) { out.titulo = resto[0]; out.interprete = resto[1] || ''; }
  }
  out.titulo = out.titulo.replace(/\s*\((?:part\.?|feat\.?|ft\.?)\s[^)]*\)\s*$/i, '').trim();
  cab.forEach(sacar);

  // 5. El cuerpo, renglón por renglón.
  const C = [];
  cuerpo.forEach(l => {
    if (RUIDO.some(re => re.test(l)) || TAB.test(l) || DIAGRAMA.test(l)) return sacar(l);
    // "//  VERSO" (La Cuerda): sin las barras, si es un título.
    if (/^\s*\/\/\s*\S/.test(l) && tituloLibre(sinBarras(l).trim())) return C.push(sinBarras(l).trim());
    // Renglón de acordes con una marca ("G      Riff", Cifra Club): la marca se saca (con espacios, para no correr
    // las columnas) y se avisa. Si no queda ningún acorde, es otra cosa y no se toca.
    const sinMarca = l.replace(MARCA, m => ' '.repeat(m.length));
    if (sinMarca !== l && sinMarca.trim() && chordy(sinMarca) && !chordy(l)) { sacar(l.trim()); return C.push(sinMarca.replace(/\s+$/, '')); }
    C.push(l.trim() === '' ? '' : l);
  });

  // 6. Renglones vacíos: como mucho uno seguido, sin vacíos al principio ni al final.
  const T = [];
  C.forEach(l => { if (l === '' && (T.length === 0 || T[T.length - 1] === '')) return; T.push(l); });
  while (T.length && T[T.length - 1] === '') T.pop();
  // 7. Firma de quien la subió al final ("JCMUSIC"): una sola palabra suelta, después de un renglón vacío y de un
  //    renglón de acordes o un título (el final instrumental). Una palabra de letra así, al final, no aparece.
  const n = T.length, ult = n ? T[n - 1].trim() : '';
  if (n >= 3 && T[n - 2] === '' && /^[^\s[\]()]{2,30}$/.test(ult) && !chordy(ult) && !tituloLibre(ult) &&
      (chordy(T[n - 3]) || /^\s*\[[^\]]+\]/.test(T[n - 3]) || tituloLibre(T[n - 3].trim()))) { sacar(T.pop()); T.pop(); }
  return { ...out, texto: T.join('\n'), quitado };
}
