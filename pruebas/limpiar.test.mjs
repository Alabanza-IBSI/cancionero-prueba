// Pruebas del limpiador de "Pegar todo" (js/limpiar.js) con copias reales de La Cuerda, Cifra Club y Ultimate Guitar
// (referencia/ejemplos-cargar/, tal cual las copió Lautaro) y variaciones inventadas (pruebas/ejemplos-inventados/).
// Correr:  node pruebas/limpiar.test.mjs
import fs from 'node:fs';
import { limpiarSitio } from '../js/limpiar.js';
import { partirCancion } from '../js/pegar.js';

const raiz = new URL('..', import.meta.url);
let fallas = 0, ok = 0;
const igual = (a, b, msg) => {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x === y) ok++; else { fallas++; console.log('✗ ' + msg + '\n    esperado ' + y + '\n    obtenido ' + x); }
};
const leer = (dir, f) => fs.readFileSync(new URL(dir + f, raiz), 'utf8');
const partes = t => partirCancion(t).partes.map(p => (p.nombre || p.tipo) + (p.rep > 1 ? ' x' + p.rep : '') + (p.de ? '=' : ''));
// Lo que nunca tiene que quedar en el texto limpio.
const BASURA = /lacuerda|ultimate|cifra ?club|valora|comentarios|page \d|tuning|sintonizaci|calificaci|rasgueo|composi[cç]|colabora|https?:|\|-|^\s*parte \d+ de|\[\/?tab|\[\/?ch\]|enviado por|desfile autom|otras canciones/im;

const CASOS = {
  'referencia/ejemplos-cargar/': {
    'cifraclub_La Bendición_pc.txt': { titulo: 'La Bendición', interprete: 'Elevation Worship', tono: 'Bb', capo: 0,
      partes: ['Intro', 'Estrofa', 'Coro', 'Estrofa', 'Coro x2=', 'Inter', 'Puente', 'Coro=', 'Puente', 'Final'] },
    'cifraclub_La Bendición_celu.txt': { titulo: 'La Bendición', interprete: 'Elevation Worship', tono: 'Bb', capo: 0,
      partes: ['Intro', 'Estrofa', 'Coro', 'Estrofa', 'Coro x2=', 'Inter', 'Puente', 'Coro=', 'Puente', 'Final'] },
    'cifraclub_Glorioso Dia_pc.txt': { titulo: 'Glorioso Día', interprete: 'Passion', tono: 'D', capo: 0,
      partes: ['Intro', 'Estrofa', 'Coro', 'Inter', 'Estrofa', 'Coro', 'Coro=', 'Final'] },
    'LaCuerda_La Bendición_pc.txt': { titulo: 'La Bendición', interprete: 'Elevation Worship', tono: '', capo: 0,
      partes: ['Intro', 'Estrofa', 'Coro', 'Intro', 'Puente', 'Puente', 'Coro='] },
    'LaCuerda_La Bendición_celu.txt': { titulo: 'La Bendición', interprete: 'Elevation Worship', tono: '', capo: 0,
      partes: ['Intro', 'Estrofa', 'Coro', 'Intro', 'Puente', 'Puente', 'Coro='] },
    'ultimateguitar_The Blessing_pc.txt': { titulo: '', interprete: '', tono: '', capo: 0, bpm: '70',
      partes: ['Estrofa', 'Coro', 'Estrofa', 'Coro x2=', 'Puente', 'Coro x2='] },
    'ultimateguitar_The Blessing_celu.txt': { titulo: 'The Blessing', interprete: 'Kari Jobe feat. Cody Carnes', tono: 'G', capo: 4,
      partes: ['Estrofa', 'Coro', 'Estrofa', 'Coro x2=', 'Puente', 'Coro x2='] },
  },
  'pruebas/ejemplos-inventados/': {
    'LaCuerda_Inventada capo y tab_pc.txt': { titulo: 'Canción Inventada', interprete: 'Grupo Inventado', tono: '', capo: 2,
      partes: ['Intro', 'Estrofa', 'Coro x2'] },
    'ultimateguitar_Inventada ch y tab_pc.txt': { titulo: 'Invented Song', interprete: 'Invented Band', tono: 'C', capo: 3,
      partes: ['Intro', 'Estrofa', 'Precoro', 'Coro', 'Inter'] },
    'cifraclub_Inventada pt y tab_pc.txt': { titulo: 'Canção Inventada', interprete: 'Banda Inventada', tono: 'E', capo: 0,
      partes: ['Intro', 'Estrofa', 'Precoro', 'Coro', 'Puente'] },
  },
};
for (const [dir, casos] of Object.entries(CASOS)) for (const [f, e] of Object.entries(casos)) {
  const r = limpiarSitio(leer(dir, f));
  igual({ titulo: r.titulo, interprete: r.interprete, tono: r.tono, capo: r.capo }, { titulo: e.titulo, interprete: e.interprete, tono: e.tono, capo: e.capo }, f + ': datos');
  if (e.bpm) igual(r.bpm, e.bpm, f + ': bpm');
  igual(partes(r.texto), e.partes, f + ': partes');
  igual((BASURA.exec(r.texto) || [null])[0], null, f + ': sin texto del sitio');
  igual(limpiarSitio(r.texto).texto, r.texto, f + ': limpiar dos veces no cambia nada');
  igual(r.quitado.length > 0, true, f + ': avisa lo que sacó');
}
// pc y celu de Cifra Club ("Copiar acordes") quedan iguales.
const cc = f => limpiarSitio(leer('referencia/ejemplos-cargar/', f)).texto;
igual(cc('cifraclub_La Bendición_pc.txt'), cc('cifraclub_La Bendición_celu.txt'), 'Cifra Club: pc = celu');
// Acordes arriba de la letra, en su columna (Cifra Club trae espacios de ancho cero al principio).
igual(cc('cifraclub_La Bendición_pc.txt').includes('Bb/D                   F4\n     Que extienda Su amor'), true, 'Cifra Club: columnas');
// La Cuerda: "//  VERSO" → título; la letra no se pierde.
const lc = limpiarSitio(leer('referencia/ejemplos-cargar/', 'LaCuerda_La Bendición_pc.txt'));
igual(lc.texto.split('\n').includes('VERSO'), true, 'La Cuerda: // VERSO');
igual(lc.texto.includes('Su presencia te acompañe donde quiera'), true, 'La Cuerda: letra del puente');

// Lo que ya está limpio (formato Word, letra sola) no cambia.
const WORD = `Mi canción [G]

[Intro] G D Em C

[Estrofa 1]
G           D
Una letra de prueba
Em          C
y otra más

[Coro] x2
C     G
Coro`;
igual(limpiarSitio(WORD).texto, WORD, 'formato Word: queda igual');
igual(limpiarSitio(WORD).quitado, [], 'formato Word: no saca nada');
igual(partirCancion(limpiarSitio(WORD).texto).titulo, 'Mi canción', 'formato Word: título del primer renglón');
const LETRA = 'Una letra sin acordes\nque sigue acá\n\nCoro:\nG D\nel coro';
igual(limpiarSitio(LETRA).texto, LETRA, 'letra con un título: queda igual');

// Marca en un renglón de acordes ("G      Riff", Glorioso Día de Cifra Club): queda el acorde en su columna.
const gd = limpiarSitio(leer('referencia/ejemplos-cargar/', 'cifraclub_Glorioso Dia_pc.txt'));
igual(gd.texto.split('\n').some(l => /^\s+G\s+Riff$/.test(l)), false, 'marca Riff: se saca del renglón de acordes');
igual(gd.texto.includes('          G\nGlorioso día, tu sangre me rescató'), true, 'marca Riff: el acorde queda en su columna');
igual(limpiarSitio('[Coro]\nG\nSolo tú\n').texto.includes('Solo tú'), true, 'la palabra Solo en la letra: queda');

// Firma al final (visto en el teléfono, 07-12): "[Final]\nD\n\nJCMUSIC" → sin la firma, y avisa.
const FIRMA = limpiarSitio('Canción\nArtista\n\nTono: D\n\n[Coro]\nD\nUna letra\n\n[Final]\nD\n\nJCMUSIC');
igual(FIRMA.texto.endsWith('[Final]\nD'), true, 'firma al final: se saca');
igual(FIRMA.quitado.includes('JCMUSIC'), true, 'firma al final: se avisa');
igual(limpiarSitio('[Coro]\nD\nUna letra\n\nAmén').texto.endsWith('Amén'), true, 'palabra final después de letra: queda');

// La Cuerda, texto seleccionado y compartido (visto en el teléfono, 08-12): nota "8.16/10 (31)" y créditos arriba.
const LC2 = limpiarSitio(`"
Glorioso Día
Passion
8.16/10 (31)Passion corregir
desconocido
pssn0013
Enviado por Jean
MODIFICACIÓN A LA TRANSCRIPCIÓN DE:
Patricia Munoz (U:Pmunoz)
****************

INTRO: D

    D
Mi vergüenza me sepultó`);
igual([LC2.titulo, LC2.interprete, LC2.texto.split('\n')[0]], ['Glorioso Día', 'Passion', 'INTRO: D'], 'La Cuerda compartido: sin encabezado');
// Mismo coro = misma letra Y mismos acordes; no cuentan espacios ni mayúsculas (08-12). Si cambia uno, son dos coros.
const nombres = t => partirCancion(t).partes.map(p => p.tipo + (p.de ? '=' : ''));
igual(nombres("[Coro]\nG    D\nGlorioso día\n\n[Estrofa]\nD\notra\n\n[Coro]\nG D\nGlorioso Día!"), ['Coro', 'Estrofa', 'Coro='], 'mismo coro con otros espacios y mayúsculas: el mismo');
igual(nombres("[Coro]\nG\nGlorioso día\n\n[Coro]\nG  D\nGlorioso día"), ['Coro', 'Coro'], 'misma letra, otros acordes: dos coros');
igual(nombres("[Coro]\nG\nGlorioso día\n\n[Coro]\nG\nOtra letra"), ['Coro', 'Coro'], 'mismos acordes, otra letra: dos coros');
console.log(`${ok} OK, ${fallas} fallas`);
process.exit(fallas ? 1 : 0);
