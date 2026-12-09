# Plan: cargar canciones pegando o compartiendo (FASE 1, sin código)

## Objetivo
Cargar una canción copiada de La Cuerda, Cifra Club o Ultimate Guitar sin acomodarla a mano.
1. **Limpieza al pegar** en "Pegar todo" (Cargar canción).
2. **Compartir → Cancionero** (Web Share Target) en Android: abre Cargar canción con lo compartido ya limpio.

La app y el motor no piden páginas de esos sitios: el texto lo trae la persona.

## Criterios de aceptación
- Al menos 3 copias reales por sitio, del celular y de la compu, guardadas como fixtures en `pruebas/`.
  - Tras `limpiarSitio` + `partirCancion`: título, intérprete y tono correctos cuando el texto los trae.
  - Partes con los nombres de la app ("Estrofa", "Coro", "Precoro", "Puente", "Intro", "Inter", "Final"), con "xN".
  - Acordes en renglón propio arriba de la letra, en su columna.
  - Sin publicidad, créditos, "Tom/Key/Capo/Afinación", diagramas, tablaturas, links ni botones del sitio.
- Texto ya limpio (formato Word actual) entra y sale igual: la limpieza es idempotente y no toca lo que ya funciona.
- `node pruebas/conversor.test.mjs` (85 OK), `tonos`, `links` y `planilla` siguen pasando.
- Android, PWA de prueba instalada: "Compartir → Cancionero" abre Cargar canción.
  - Si llega texto: queda en el cuadro de Pegar todo, limpio y reconocido.
  - Si solo llega un link: se muestra el link y "Pegá acá el texto de la canción". Nunca se busca el link.
- La revisión y publicación actuales no cambian.
- 375 y 412 px sin desbordes.

## Enfoque
### 1. Limpiador (`js/limpiar.js`, nuevo, sin dependencias)
`limpiarSitio(texto) → { texto, titulo?, interprete?, tono?, quitado: [renglones] }` corre antes de `partirCancion` (js/pegar.js). El texto limpio vuelve al cuadro, así la persona ve qué quedó.

Pasos, todos por renglón y conservadores (si dudo, el renglón queda):
1. Detectar el sitio por marcas del texto ("Cifra Club", "cifraclub", "Ultimate Guitar", "ultimate-guitar.com", "lacuerda.net", "Tom:", "Tuning:", "Capo:"). Sin marcas, solo limpieza genérica.
2. Encabezado:
   - Título e intérprete de los primeros renglones ("Canción - Artista", "Canción · Artista", "Canción Chords by Artista").
   - Tono de "Tom: G", "Key: G", "Tono: G".
   - Capo: si es capo N, el tono real es tono+N. Va a decisión (f).
3. Quitar:
   - Renglones de publicidad/menú/créditos por lista de frases conocidas por sitio ("Composição de", "Colaboração e revisão", "Imprimir", "Transportar", "Rating", "Last update", "Reportar error", "Ver video"…).
   - URLs sueltas, tablaturas (`^[eBGDAE]\|[-0-9|hp/\\]+`), diagramas (`x32010`, "EADGBe" y grillas), "[tab]...[/tab]", "[ch]G[/ch]" → "G".
4. Partes: mapear "[Primeira Parte]", "[Segunda Parte]", "[Refrão]", "[Pré-Refrão]", "[Solo]", "[Verse 1]", "[Pre-Chorus]", "[Instrumental]", "Coro:", "CORO:" a lo que ya reconoce `partirCancion`. Se agregan solo los nombres que falten (primeira/segunda/terceira, pré-refrão, solo) en `PARTES`/`TIPOS` de js/pegar.js, con test contra el motor donde aplique.
5. Acordes en línea `[G]letra` (formato ChordPro/UG app) → renglón de acordes arriba con las columnas.
6. Espacios: tabs a 4 espacios; ya lo hace `partirCancion`. No se recorta la sangría de los renglones de acordes: la columna importa.

Si `quitado` no está vacío, se muestra "Saqué N renglones que no eran de la canción (ver)" con la lista. Así nada desaparece en silencio.

### 2. Integración
- `reconocer()` en js/app.js: `const l = limpiarSitio(todo.value)`, después `todo.value = C.pegado = l.texto`. Completa título, intérprete y tono solo si están vacíos (igual que hoy), y luego `partirCancion`.
- `original` que se manda al motor al publicar: va el texto limpio (`C.pegado`). Así el Word sale sin basura.
- Motor: sin cambios. El conversor del motor recibe el texto canónico como hoy.
- ChordSheetJS: no conviene.
  - Parsea ChordPro/UG bien, pero no saca la basura de la página ni conoce nuestros títulos.
  - Duplicaría las reglas que ya comparten app y motor (`pruebas/conversor.test.mjs` las compara).
  - Agrega ~100 KB al shell offline.
  - Se usa el conversor propio, sin dependencias nuevas.

### 3. Compartir (Web Share Target)
- manifest: `"share_target": { "action": "./", "method": "GET", "params": { "title": "st", "text": "sx", "url": "su" } }`.
  - GET: no hace falta tocar el fetch del service worker. La navegación ya se sirve del caché con `ignoreSearch`, así que funciona sin conexión.
- js/app.js, al arrancar y antes del `replaceState` que manda al Inicio (línea ~332):
  - Si hay `st/sx/su`, se arma un borrador de carga: texto = sx (o título + sx), link = su si existe.
  - Se limpia la dirección (`replaceState` sin los parámetros) y se va a `#/canciones/cargar`.
  - Si ya había un borrador con texto, pregunta antes de reemplazarlo.
- Solo link: el cuadro queda vacío con el link visible y el aviso "Abrí la canción, copiá el texto y pegalo acá". Botón "Pegar" con `navigator.clipboard.readText()` donde exista.
- Cargar canción exige estar logueado como admin para publicar. Se puede compartir sin login: el borrador queda guardado y pide ingresar al publicar.
- sw.js: solo sube VERSION y agrega `js/limpiar.js` a FILES.

### 4. iPhone
Safari/iOS no soporta `share_target`. Alternativa en iPhone: copiar, abrir Cargar canción y tocar "Pegar" (lee el portapapeles con el permiso de iOS). Mismo resultado, un toque más.

Opcional, a decidir: un Atajo de iOS que abra `…/?sx=<texto copiado>`. Necesita que cada uno lo instale; no lo recomiendo.

### 5. Prototipo aislado (FASE 2)
- Rama `prueba-cargar` desde `desarrollo`; se publica solo en `Alabanza-IBSI/cancionero-prueba`.
- Mismo origen (`alabanza-ibsi.github.io`):
  - Las cachés del SW ya se separan (`PFX` en sw.js).
  - **localStorage NO se separa**: prefs, borrador de carga, cuentas y sesión de admin se comparten con la app real en el mismo teléfono.
  - En la copia de prueba, las claves `cancionero…` llevan el prefijo `prueba:` cuando el path es `/cancionero-prueba/`.
  - Además, el scope distinto hace que se instale como otra app.
- `?demo=1`: no escribe en Drive, planilla ni reuniones. El motor no se sube.
  - El start_url y el action del share deben conservar `?demo=1`, o Publicar en demo debe quedar inactivo.

## Riesgos
- Cambiar el manifest en la app instalada: Chrome Android regenera la WebAPK (puede tardar hasta un día y pedir actualizar). En la copia de prueba el riesgo es solo para quien la instale. En la app real no se toca nada hasta el OK.
- Falso positivo del limpiador que borra un renglón de letra (por ejemplo, una letra que dice "Intro" o "Capo"). Mitigación: listas cerradas por sitio, la lista "Saqué N renglones" y la regla de no quitar renglones con letra seguida de acordes.
- Textos con acordes en línea mal alineados después de pasarlos arriba (caracteres anchos, tildes combinadas).

## Fuera de alcance
- Buscar o descargar desde los sitios.
- Atajos de iOS.
- Cambios en el motor.
- Importar archivos (PDF, imagen).
- Merge a `desarrollo`/`main`.

## Verificación (FASE 2)
- `node pruebas/limpiar.test.mjs`: fixtures reales (≥3 por sitio, celular y compu) → salida esperada exacta. Idempotencia: `limpiar(limpiar(x)) == limpiar(x)`. Las canciones de `pruebas/canciones-prueba.json` pasadas por el limpiador no cambian.
- Los 4 tests actuales.
- Manual: preview a 375/412 con `?demo=1`. Pegar cada fixture → Reconocer → vista previa correcta. Abrir `./?demo=1&sx=…&su=…` → Cargar canción con el texto. Android real instalado desde cancionero-prueba → Compartir desde Chrome y desde la app de cada sitio.

## Al pasar a desarrollo
- Volver el nombre del manifest a "Cancionero" (hoy "Cancionero (prueba)" / "Cancionero prueba").
- Sacar el cambio de demo que deja cargar sin publicar (formulario de Cargar canción y botón "+ Cargar canción" en demo, aviso "Modo demo: no se publica nada").
- js/prefijo.js puede ir: en la app real (fuera de /cancionero-prueba/) no hace nada.
