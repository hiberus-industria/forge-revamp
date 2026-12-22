---
name: Forge
description: Centro de observabilidad del gasto en IA del área Industria 5.0 (Hiberus). Dirección visual «Lápiz y tinta», libro de obra.
locale: es-ES
colors:
  light:
    paper: "#ECF0E8"
    sheet: "#F8FAF6"
    ink: "#1C2541"
    on-ink: "#F8FAF6"
    graphite: "#5E6672"
    red-pencil: "#B23A2A"
    highlighter: "#E9DD62"
    highlighter-soft: "rgba(233,221,98,.38)"
    rule: "#D3DACD"
  dark:
    paper: "#141A29"
    sheet: "#1B2335"
    ink: "#E4E9E0"
    on-ink: "#141A29"
    graphite: "#9AA3B2"
    red-pencil: "#F08A72"
    highlighter: "rgba(217,204,90,.38)"
    highlighter-soft: "rgba(217,204,90,.16)"
    rule: "#2C3650"
typography:
  family: "Recursive"
  axes: { CASL: "0 tinta (UI y títulos) | 1 lápiz (provisional y notas al margen)", MONO: "1 solo para código" }
  numbers: "tabular-nums, alineadas a la derecha, es-ES"
  scale:
    display:      { size: 40px, line: 46px, weight: 650, tracking: -0.015em }
    figure:       { size: 28px, line: 36px, weight: 650 }
    title:        { size: 20px, line: 28px, weight: 650 }
    lead:         { size: 20px, line: 28px, weight: 400, color: graphite }
    body:         { size: 16px, line: 24px, weight: 400 }
    caption:      { size: 14px, line: 20px, weight: 400 }
    # Solo números de día en tiras del mes y ejes de días.
    day-number:   { size: 12px, line: 16px, weight: 400 }
    # Solo en el informe de cliente (documento A4): report-title 36/44 650, footnote 13/20.
    report-title: { size: 36px, line: 44px, weight: 650, tracking: -0.015em }
    footnote:     { size: 13px, line: 20px, weight: 400 }
  weights: "400 y 650; ningún otro"
rounded:
  control: 4px
  sheet: 4px
  mark: 2px
  none: 0
spacing:
  baseline: 24px
  page-padding: "40px 56px 64px (móvil: 24px 16px 48px)"
  header-gap: 32px
  sheet-padding: "24px 28px (móvil: 20px 16px)"
  sheet-gap: 24px
  section-gap: 48px
  row-padding: "14px 16px 14px 0 (la última celda sin padding derecho)"
  content-max: 1200px
  nav-width: 240px
  measure: "760px (cabecera)"
elevation:
  all: none
components:
  button:           { height: "40px; 44px (lg) solo para la acción principal de la cabecera o del pie de una hoja", padding: "0 18px", radius: 4px, font: "16px/650" }
  button-primary:   { bg: ink, fg: on-ink }
  button-secondary: { bg: transparent, fg: ink, border: "inset 0 0 0 1px rule" }
  button-link:      { fg: ink, decoration: "underline, offset 3px", weight: 400 }
  button-danger:    { bg: transparent, fg: red-pencil, border: "inset 0 0 0 1px red-pencil" }
  button-disabled:  { opacity: .4, cursor: not-allowed }
  input:            { height: 40px, padding: "0 12px", radius: 4px, bg: paper, border: "inset 0 0 0 1px rule", font: "16px" }
  tab:              { height: 44px, active: "650, fondo sheet, inset 0 3px 0 highlighter; unida a la hoja de debajo", inactive: "fg graphite" }
  filter-chip:      { height: 40px, radius: 4px, active: "bg highlighter, 650", inactive: "inset 0 0 0 1px rule" }
  toolbar:          { place: "sobre paper, entre la cabecera y la primera hoja", content: "filtros de la pantalla: chips y selects, siempre aquí" }
  sheet:            { bg: sheet, radius: 4px, padding: sheet-padding, head: "h2 title + leyenda, nota o controles propios de la hoja en la misma línea" }
  section-title:    { font: figure, use: "agrupa varias hojas («Las cifras», «El catálogo»); acción opcional a la derecha" }
  group-head:       { font: "14px/650", sum: "graphite 400", border-bottom: "1px solid ink", shape: "una sola celda que ocupa toda la fila" }
  table-row:        { padding: row-padding, border-bottom: "1px solid rule de lado a lado; la última fila de la tabla, sin regla", font: body, primary: "16px/650" }
  empty-state:      { message: "20px/28px ink", why: "16px graphite", action: "botón de 40 px debajo" }
  nav-active:       { weight: 650, mark: "linear-gradient(transparent 58%, highlighter 58% 92%, transparent 92%)" }
  count-badge:      { fg: red-pencil, font: "14px CASL 1", shape: "sin fondo ni píldora" }
  margin-note:      { font: "14px/20px CASL 1", fg: graphite, place: "tercera columna de la rejilla etiqueta | trazo | nota; en móvil, debajo" }
  brand:            { font: "24px/32px 650, tracking -0.02em", use: "solo el logotipo «forge» de la navegación" }
  toast:            { bg: highlighter-soft, radius: 2px, font: caption }
---

# DESIGN.md — Forge

Especificación visual de la SPA (`web/`) para personas y agentes. Los valores de arriba son la fuente de verdad. El porqué de cada pantalla está en `docs/design/visual-direction.md`, y el prototipo interactivo en `docs/design/prototype/`.

## Overview

Forge es un **cuaderno de trabajo**, un libro de obra. Cada cifra está **a lápiz** mientras es provisional y pasa **a tinta** cuando alguien la confirma o se cierra el mes; las notas que leen un dato van a lápiz en el margen. El elemento que une el producto es **el trazo de la issue**: sus sesiones y sus hitos sobre un calendario, en Tu trabajo, Issues, la ficha y Equipo. El único momento orquestado es confirmar el día en Horas.

- Todas las pantallas comparten la misma anatomía (navegación, cabecera, filtros, hojas). Las personales (Tu trabajo, Issues, Horas, Ajustes) llevan menos filas; las de gestión (Proyectos, Cierre de mes, Catálogo, Salud, informe de cliente) son densas como un libro mayor, con filas en la pauta y cifras alineadas. La jerarquía la dan la tipografía y las hojas, no las tarjetas.
- Cada pantalla **empieza por su conclusión**: el título es el hallazgo, con cifras, y la entradilla de 20 px da el matiz, antes de cualquier tabla o gráfico.
- Interfaz en español (es-ES): `1.234,56 €`, `1.234,56 $`, `3 h 20`, `64 %`.

## Colors

| Token | Uso | Nunca |
|---|---|---|
| `paper` | Fondo de la app | — |
| `sheet` | Hojas (superficies). Las capas se distinguen por tono | Sombras para separar capas |
| `ink` | Texto, cifras confirmadas o cerradas, botón principal | — |
| `on-ink` | Texto sobre `ink` | — |
| `graphite` | Lo provisional y lo secundario: sugerencias, notas al margen, cabeceras, mes abierto | Texto principal |
| `red-pencil` | **Pendiente, error o umbral de aviso fijo**: días sin confirmar, consumos sin tarea, modelo sin decidir, dispositivo sin enviar, herramienta en pausa, campo inválido; contexto ≥ 70 %, CI en rojo, una issue > 2× lo normal de su tipo y los umbrales de cada pantalla en `visual-direction.md` | Color de categoría, gasto del mes, notas, «mucho» sin umbral |
| `highlighter` | Hoy, elemento activo de la navegación, pestaña o filtro seleccionados | Decoración, botones |
| `highlighter-soft` | Fila seleccionada o recién cambiada, confirmaciones | Fondos de sección |
| `rule` | Pautas, bordes de controles, separadores | — |

- Solo dos colores tienen significado: el lápiz rojo y el subrayador. Todo lo demás es tinta y grafito.
- El texto sobre el subrayador es siempre `ink`, también en oscuro.
- Contraste: todo el texto ≥ 5:1 en ambos modos (el mínimo es el grafito sobre `paper` en claro, 5,03:1).
- **Modo oscuro = «plano azul»**: la misma hoja de noche, no negro con un acento ácido.
- **El informe de cliente** se pinta siempre con la paleta clara, aunque la app esté en oscuro: es papel.
- Gráficos: tintas (`ink` al 100 / 62 / 34 % y `graphite`), nunca un color por categoría. En un reparto, «Otros» va en `ink` al 14 %: `graphite` se confunde con el 62 %.

### Patrones

| Patrón | Valor | Significa |
|---|---|---|
| Rayado a lápiz | `repeating-linear-gradient(135deg, graphite 0 1.2px, transparent 1.2px 5px)` + `inset 0 0 0 1px graphite` | Parte sin confirmar dentro de algo en tinta |
| Relleno en tinta | `background: ink` | Confirmado o cerrado |
| Cuadro hueco | `inset 0 0 0 1.5px ink` | Cerrado sin confirmar |
| Raya baja | `inset 0 -2px 0 rule` | Laborable sin actividad |
| En blanco | nada | Fin de semana, festivo o sin datos |

## Typography

Una sola familia, **Recursive** (variable, OFL), autoalojada. Se carga con `@fontsource-variable/recursive/full.css`, que trae los ejes `CASL` y `MONO`.

| Uso | Ajuste |
|---|---|
| UI y cifras confirmadas (tinta) | `font-variation-settings: 'CASL' 0` |
| Lo provisional y las notas al margen (lápiz) | `font-variation-settings: 'CASL' 1` + color `graphite` |
| Código, rutas, comandos, nombres de modelo y de repo | `font-variation-settings: 'MONO' 1` |
| Todas las cifras | `font-variant-numeric: tabular-nums`, alineadas a la derecha |

Escala (ver `typography.scale`):

- Cinco pasos: 14 / 16 / 20 / 28 / 40, sin intermedios. `display` es el título de pantalla. `lead` es la entradilla con la conclusión, en `graphite` para que no compita con el título. `title` titula las hojas. `body` es el texto base y las filas, y sus 24 px marcan la pauta. `caption` va en metadatos, notas, cabeceras de tabla, leyendas y ejes.
- `figure` es para cifras grandes («6 h 30») y para los títulos de sección (`section-title`). `day-number` solo numera días en tiras y ejes. `report-title` y `footnote` solo existen en el informe de cliente (documento A4). El logotipo «forge» (`brand`, 24 px) es la única otra excepción.
- Dos pesos: 400 y 650. Ni 500, ni 600, ni 700.
- Formato numérico: `Intl.NumberFormat('es-ES', { useGrouping: 'always' })`. Sin `useGrouping: 'always'`, los números de 4 cifras salen sin punto de millar.

## Layout

Todas las pantallas tienen la misma anatomía, sin excepciones (Horas incluida):

1. **Navegación**, columna de 240 px a la izquierda, en cuatro grupos: Tu trabajo, Issues y Equipo; Horas; «Gestión» (Proyectos, Cierre de mes, Catálogo, Salud); Ajustes. Los contadores de pendientes van en lápiz rojo junto a la etiqueta; el subrayador marca solo la etiqueta, no el contador. En Primeros pasos, la columna lista los pasos en lugar de las pantallas (D95).
2. **Página**: el contenido mide como mucho 1200 px, con márgenes de 40 / 56 / 64 px (arriba, lados, abajo). Ninguna pantalla define su propio ancho.
3. **Cabecera** sobre `paper`: una línea de contexto (`caption`, grafito: fecha, periodo o miga de pan), el título (`display`) y la entradilla (`lead`), en 760 px como máximo. La acción principal, si la hay, en la columna del margen: 268 px a la derecha (los 240 px de las notas al margen más el relleno de la hoja), de modo que empieza en la misma vertical que esas notas. El botón ocupa todo el ancho de la columna y su nota va debajo, en grafito, ajustada al mismo ancho; el bloque se alinea abajo con la entradilla. Dos botones (PDF y Excel) van en fila: el principal se estira y el secundario no. Un enlace de escape («Terminar más tarde») no ocupa la columna: va al borde derecho. En móvil, la columna pasa a ancho completo bajo la entradilla. 32 px hasta lo siguiente.
4. **Barra de filtros**, sobre `paper` y solo si la pantalla tiene filtros: chips de periodo o de alcance primero, después los selects. Los filtros de la pantalla nunca van dentro de una hoja ni junto al título.
5. **Hojas** (`sheet`), separadas 24 px y nunca anidadas. Cada una empieza con su `h2` (`title`) y, en la misma línea, su leyenda, una nota breve o los controles que solo afectan a esa hoja. Si una pantalla agrupa varias hojas bajo un tema, el grupo lleva un título de sección (`figure`) 48 px por encima. Unas pestañas van pegadas a la hoja que cambian.

Ver «Superficies y jerarquía» y «El trazo de la issue» en `docs/design/visual-direction.md`.

- **Rejilla de tres columnas** (`.tl` en el prototipo): etiqueta (220–280 px) | trazo o valor | nota al margen (180–240 px). La usan el trazo de la issue, los días por persona de Cierre de mes y los proyectos de Proyectos. En móvil, una sola columna con la nota debajo.

- Dentro de una hoja, los grupos llevan una fila de cabecera de una sola celda (nombre, subtotal en grafito y, si hace falta, un enlace a la derecha) con regla en tinta; cada fila, regla de lado a lado y una sola cifra principal. **La última fila de una tabla no lleva regla**: el borde de la hoja ya cierra.
- Las tablas son rejillas (`display:grid` con `role="table"`, filas con `display:contents`), con columnas fijas para las cifras y `nowrap` en importes y carpetas. Las filas secundarias (PR, herramientas de un dispositivo) llevan borde discontinuo.
- Las listas que no son tablas (dispositivos, campos de un evento) separan sus elementos con una regla entre ellos, nunca después del último.
- **Una acción principal por pantalla.** Va en la cabecera o en el pie de la hoja a la que afecta: nota flexible a la izquierda y botón `flex:none` a la derecha, para que no se parta.
- Implementación de referencia: `docs/design/prototype/forge.css`. Las reglas de esta sección las comprueba el visor del prototipo (`viewer.html?…&a=audit`).

## Elevation

Ninguna. Sin sombras ni degradados decorativos. Las capas se separan por tono (`paper` → `sheet`) y los controles se marcan con un borde interior de 1 px.

## Shapes

- 4 px en controles y hojas. 2 px en barras, celdas de tiras, filas resaltadas y avisos breves.
- Sin píldoras. Los contadores son un número a lápiz rojo junto a la etiqueta, sin fondo.

## Components

| Componente | Notas |
|---|---|
| Botón principal | `ink` con texto `on-ink`; 44 px en la cabecera y en el pie de hoja, 40 px dentro de filas. Uno por pantalla. El texto dice la acción exacta: «Confirmar día», «Cerrar diciembre», «Guardar cambios» |
| Botón deshabilitado | Mantiene su nombre («Confirmar y enviar a Redmine», «Cerrar diciembre»); el motivo va en una línea junto a él («Primero, el modelo de abajo.») o en la cabecera de lo que falta |
| Fila de decisión | «Por decidir» (Catálogo) y modelos sin decidir (Cierre de mes): qué es · `select` + «Asignar» (secundario) en una línea · efecto al margen. La sugerencia, preseleccionada y a lápiz («Parece …»); resuelta, la respuesta en tinta en su sitio. En móvil, el `select` a todo el ancho y el botón debajo |
| Botón secundario | Transparente con borde `rule` |
| Enlace de acción | Subrayado con offset de 3 px: «Quitar», «Deshacer», «Cancelar» |
| Acción destructiva | Texto y borde `red-pencil`. Siempre con confirmación en línea que diga la consecuencia |
| Pestañas | La activa con fondo `sheet`, 650 y una raya superior de 3 px en `highlighter`, unida a la hoja que cambia; las demás en `graphite`. Contador a lápiz rojo si hay algo pendiente |
| Filtros | Chips de 40 px en la barra de filtros; el activo con fondo `highlighter` y 650 |
| Campos | 40 px, fondo `paper` dentro de una hoja, etiqueta encima en `caption`, validación en línea en `red-pencil` bajo el campo |
| Estado vacío | Dentro de la hoja que estaría llena: qué pasó (20 px), por qué (16 px grafito) y el siguiente paso (botón de 40 px) |
| Pendiente | Sin cajas de aviso: se marca donde está (contador en la navegación o en una pestaña, día en rojo en el eje, cabecera de grupo en rojo como «Sin tarea», nota en rojo al margen) |
| Nota al margen | 14 px a lápiz en `graphite`, una o dos líneas, en la tercera columna; solo si hay algo que decir |
| Confirmación | Línea con `highlighter-soft` que usa el mismo verbo que el botón («Confirmar día» → «Día confirmado») |
| Tira del mes | 31 celdas: tinta, rayado, hueco o en blanco según los patrones. El día de hoy se marca con el subrayador en su número |
| Barra con referencia | Barra en tinta sobre pista `rule`, con una raya vertical para la media o lo normal (mediana). Escala común cuando se comparan filas |
| Trazo de la issue | Sesiones como barras (altura según coste; rojo si es una sesión con contexto alto: 3 o más llamadas con el contexto ≥ 70 %, D106), hitos bajo la línea base (PR y revisiones, CI en rojo, merge), banda gris con lo normal de su tipo. Ver `visual-direction.md` |
| Vista previa imprimible | Hoja A4 (794 px) siempre en claro; `@media print` deja solo la hoja |

## Motion

- Solo como respuesta a una acción (abrir, asignar, confirmar). Nada se anima al cargar.
- **Lápiz → tinta**: `transition: color .5s ease, font-variation-settings .5s ease, background-color .6s ease`, con un retardo escalonado de 6–12 ms por celda o fila al confirmar el día o cerrar el mes.
- `prefers-reduced-motion: reduce` → sin transiciones.

## Responsive

- El corte está en **760 px del contenedor** (`container-type: inline-size` en la raíz, `@container (max-width: 760px)`), no del viewport.
- En móvil, la navegación es una barra fija de una línea con desplazamiento horizontal y el borde derecho difuminado (`mask-image: linear-gradient(90deg, #000 82%, transparent)`). Se oculta la etiqueta «Gestión». Las notas al margen pasan debajo de su fila.
- Las mismas medidas en todas las pantallas: márgenes de página 24 / 16 / 48 px, hojas con 20 px × 16 px de relleno, título 28 / 36, entradilla 16 / 24.
- Horas: las pestañas de días se quedan (sin el nombre del día) y cada línea se apila (proyecto, tarea y, debajo, las horas con − / + y el coste).
- Las tablas se apilan (una celda por línea, regla solo bajo la última) o esconden las columnas secundarias. Solo la vista previa del informe A4 se desplaza en horizontal.
- La barra de filtros reparte los selects a lo ancho.

## Do's and Don'ts

**Sí**
- Empezar cada pantalla por la conclusión en una frase, con cifras.
- Mostrar lo provisional con el estilo de lápiz y lo confirmado con el de tinta en cifras, barras, tiras y notas. Los títulos (`h1`, títulos de sección y de hoja) van siempre en tinta: su tipografía no cambia con el estado. En los textos se nombra con el vocabulario del dominio (sin confirmar / confirmado para el día, provisional / definitivo para las cifras del mes), nunca con la metáfora: la interfaz no dice «a lápiz», «en tinta» ni «entintar».
- Explicar cada vacío y cada error con lo que pasó y el siguiente paso. El arreglo va donde aparece el problema.
- Explicar las sugerencias («Parece GPT-5.3 Codex (OpenAI).») y no aplicar nada solo.
- Cortar texto: cada frase se gana su sitio; nada de subtítulos que repiten el título ni notas de relleno.
- Dar escala común a las barras que se comparan.
- Mostrar el efecto de un cambio antes de aplicarlo («Cuentan desde hoy. Los días confirmados no cambian»).

**No**
- Rojo para algo que no esté pendiente, no sea un error ni supere un umbral de aviso fijo; nunca como color de categoría.
- Cajas de aviso, banners o columnas de «insights».
- Etiquetas en mayúsculas, «→» en botones, uniones con punto medio, monoespaciada para cifras.
- Tarjetas idénticas en cuadrícula, sombras, degradados decorativos o píldoras.
- Crema + serif + terracota, o negro con un acento ácido.
- Nombres de personas en lo que ven todos o el cliente: el detalle por persona es solo para managers.
- Gráficos que hay que aprender a leer (se descartó un nomograma en Proyectos): mejor una lista ordenada con su definición.

## Known Gaps

- **Ejes de Recursive en Fontsource**: verificado en P2.1a. `@fontsource-variable/recursive/full.css` trae `wght`, `CASL`, `MONO`, `slnt` y `CRSV`; es el que carga `web/src/styles.css`.
- **Foco y hover**: el foco es `outline: 2px solid currentColor; outline-offset: 2px` (base del tema) y el velo de las filas pulsables, la variable `--hover-veil` del tema (tinta al 3,5 % en claro, blanco al 3 % en oscuro), sin token en el frontmatter: no es un color con significado (P2.1a).

## Iteration Guide (shadcn/ui en P2.1a)

1. Estilo base: **`lyra`** (radio de 0–4 px, aristas limpias, sin elevación). Los controles miden 40 px; 44 px (`lg`) solo la acción principal de la cabecera o del pie de una hoja, y las pestañas.
2. Pasar los colores a las variables del tema. Los hex se quedan en hex.

| Token | Variable shadcn |
|---|---|
| `paper` | `--background` |
| `sheet` | `--card`, `--popover` |
| `ink` | `--foreground`, `--card-foreground`, `--popover-foreground`, `--primary`, `--ring` |
| `on-ink` | `--primary-foreground` |
| `graphite` | `--muted-foreground` |
| `red-pencil` | `--destructive` |
| `highlighter` | `--accent` (con `--accent-foreground` = `ink`) |
| `rule` | `--border`, `--input` |
| `highlighter-soft` | nueva `--highlighter-soft` |
| `graphite` como tinta de lápiz | nueva `--graphite` |

3. `--shadow-*` a `0 0 #0000`. Radios fijados en `@theme inline`: `--radius-sm: 2px`, y `--radius-md`, `--radius-lg` y `--radius-xl` a 4 px.
4. Crear las utilidades `type-*` a partir de `typography.scale`, y además `pencil` (`CASL 1` + `graphite`), `ink` (`CASL 0` + `ink`) y `hatch` (el rayado).
5. Montar una página del sistema de diseño (pares de contraste, tipografía, estados de botones y campos, los patrones de la tira) y compararla con el prototipo: `docs/design/prototype/README.md` explica cómo verlo en local.
