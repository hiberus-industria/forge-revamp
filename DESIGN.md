---
name: Forge
description: Centro de observabilidad del gasto en IA del área Industria 5.0 (Hiberus). Dirección visual «Lápiz y tinta».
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
  axes: { CASL: "0 tinta (UI) | 1 lápiz (provisional)", MONO: "1 solo para código" }
  numbers: "tabular-nums, alineadas a la derecha, es-ES"
  scale:
    display:      { size: 40px, line: 48px, weight: 650, tracking: -0.015em }
    report-title: { size: 36px, line: 44px, weight: 650, tracking: -0.015em }
    figure:       { size: 28px, line: 32px, weight: 650 }
    lead:         { size: 20px, line: 28px, weight: 400 }
    title:        { size: 18px, line: 24px, weight: 650 }
    body:         { size: 16px, line: 24px, weight: 400 }
    dense:        { size: 15px, line: 20px, weight: 400 }
    caption:      { size: 14px, line: 20px, weight: 400 }
    footnote:     { size: 13px, line: 18px, weight: 400 }
rounded:
  control: 4px
  sheet: 4px
  mark: 2px
  none: 0
spacing:
  baseline: 24px
  sheet-padding: "20px clamp(16px,2.5vw,28px) 24px"
  row-padding: "10px 0"
  content-max: 1120px
  nav-width: "200-240px"
  measure: "600-680px"
elevation:
  all: none
components:
  button-primary:   { height: 44px, padding: "0 18px", radius: 4px, bg: ink, fg: on-ink, font: "15px/650" }
  button-secondary: { height: 44px, padding: "0 18px", radius: 4px, bg: transparent, fg: ink, border: "inset 0 0 0 1px rule" }
  button-link:      { height: 40px, padding: "0 4px", fg: ink, decoration: "underline, offset 3px", weight: 500 }
  button-danger:    { height: 40px, bg: transparent, fg: red-pencil, border: "inset 0 0 0 1px red-pencil" }
  button-disabled:  { bg: transparent, fg: graphite, border: "inset 0 0 0 1px rule", cursor: not-allowed }
  input:            { height: 44px, padding: "0 12px", radius: 4px, bg: paper, border: "1px solid rule", font: "16px" }
  tab:              { height: 44px, active: "650 + inset 0 -3px 0 highlighter", inactive: "fg graphite" }
  filter-chip:      { height: 36px, radius: 4px, active: "bg highlighter, 600", inactive: "inset 0 0 0 1px rule" }
  sheet:            { bg: sheet, radius: 4px, padding: sheet-padding }
  table-row:        { padding: "10px 0", border-bottom: "1px solid rule", font: dense }
  nav-active:       { weight: 650, mark: "linear-gradient(transparent 58%, highlighter 58% 92%, transparent 92%)" }
  count-badge:      { fg: red-pencil, font: "14px CASL 1", shape: "sin fondo ni píldora" }
  pending-box:      { border: "inset 0 0 0 1px red-pencil", title: "18px/650 red-pencil" }
  toast:            { bg: highlighter-soft, radius: 2px, font: caption }
---

# DESIGN.md — Forge

Especificación visual de la SPA (`web/`) para personas y agentes. Los valores de arriba son la fuente de verdad. El porqué de cada pantalla está en `docs/design/visual-direction.md`, y el prototipo interactivo en `docs/design/prototype/`.

## Overview

Forge es un **cuaderno de trabajo**. Cada cifra está **a lápiz** mientras es provisional y pasa **a tinta** cuando alguien la confirma o se cierra el mes. Esa transición es la identidad de la app y su momento memorable: confirmar el día en «Mi día» y cerrar el mes en Cierre de mes.

- Perfil personal (Mi día, Inicio, Ajustes): aireado, una idea por bloque y en la pauta de 24 px.
- Perfil manager (Catálogo, Cierre, Informes, Rentabilidad): denso como un libro mayor, con filas en la pauta y cifras alineadas. La jerarquía la da la tipografía, no las tarjetas.
- Cada pantalla **empieza por su conclusión** en una frase (entradilla de 20 px), antes de cualquier tabla o gráfico.
- Interfaz en español (es-ES): `1.234,56 €`, `1.234,56 $`, `3 h 20`, `64 %`.

## Colors

| Token | Uso | Nunca |
|---|---|---|
| `paper` | Fondo de la app | — |
| `sheet` | Hojas (superficies). Las capas se distinguen por tono | Sombras para separar capas |
| `ink` | Texto, cifras confirmadas o cerradas, botón principal | — |
| `on-ink` | Texto sobre `ink` | — |
| `graphite` | Lo provisional y lo secundario: sugerencias, notas, cabeceras, mes abierto | Texto principal |
| `red-pencil` | **Solo pendiente o error**: días sin confirmar, consumos sin asignar, equipo sin enviar, campo inválido | «Mucho gasto», «por encima de la media», «paga extra», «al límite» |
| `highlighter` | Hoy, elemento activo de la navegación, pestaña o filtro seleccionados | Decoración, botones |
| `highlighter-soft` | Fila seleccionada o recién cambiada, confirmaciones | Fondos de sección |
| `rule` | Pautas, bordes de controles, separadores | — |

- Solo dos colores tienen significado: el lápiz rojo y el subrayador. Todo lo demás es tinta y grafito.
- El texto sobre el subrayador es siempre `ink`, también en oscuro.
- Contraste: todo el texto ≥ 4,5:1 en ambos modos; el texto principal ≥ 5:1.
- **Modo oscuro = «plano azul»**: la misma hoja de noche, no negro con un acento ácido.
- **El informe de cliente** se pinta siempre con la paleta clara, aunque la app esté en oscuro: es papel.
- Gráficos: tintas (`ink` al 100 / 62 / 34 % y `graphite`), nunca un color por categoría.

### Patrones

| Patrón | Valor | Significa |
|---|---|---|
| Rayado a lápiz | `repeating-linear-gradient(135deg, graphite 0 1.2px, transparent 1.2px 5px)` + `inset 0 0 0 1px graphite` | Parte sin confirmar dentro de algo en tinta |
| Relleno en tinta | `background: ink` | Confirmado o cerrado |
| Cuadro hueco | `inset 0 0 0 1.5px ink` | Cerrado sin confirmar |
| Raya baja | `inset 0 -2px 0 rule` | Laborable sin actividad |
| En blanco | nada | Fin de semana, festivo o sin datos |

## Typography

Una sola familia, **Recursive** (variable, OFL), autoalojada. Se instala con `@fontsource-variable/recursive`; comprueba que esa versión incluye los ejes `CASL` y `MONO`. Si no los trae, sirve el fichero variable completo desde `web/public/fonts`.

| Uso | Ajuste |
|---|---|
| UI y cifras confirmadas (tinta) | `font-variation-settings: 'CASL' 0` |
| Lo provisional (lápiz) | `font-variation-settings: 'CASL' 1` + color `graphite` |
| Código, rutas, comandos, nombres de modelo y de repo | `font-variation-settings: 'MONO' 1` |
| Todas las cifras | `font-variant-numeric: tabular-nums`, alineadas a la derecha |

Escala (ver `typography.scale`):

- `display` es el título de pantalla. `lead` es la entradilla con la conclusión. `title` titula las hojas. `body` es el texto base, y sus 24 px marcan la pauta. `dense` se usa en filas de tablas y botones, `caption` en notas, cabeceras de tabla y leyendas, y `footnote` en pies y ejes.
- `figure` es para cifras grandes («6 h 30»). `report-title` es el cliente en el informe.
- Formato numérico: `Intl.NumberFormat('es-ES', { useGrouping: 'always' })`. Sin `useGrouping: 'always'`, los números de 4 cifras salen sin punto de millar.

## Layout

- La navegación es una columna de 200–240 px a la izquierda. Arriba van las pantallas personales; debajo, el grupo «Gestión» (Cierre de mes, Informes, Catálogo), y Ajustes al final.
- El contenido mide como mucho 1040–1120 px. Las entradillas, 600–680 px.
- Cabecera de pantalla: título (`display`) y entradilla (`lead`); la acción principal, si la hay, a la derecha.
- Debajo vienen las **hojas** (`sheet`) con título `title` y una nota `caption` en `graphite` que explica para qué sirven.
- Las tablas son rejillas (`display:grid` con `role="table"`), con columnas fijas para las cifras, `nowrap` en importes y carpetas, y un borde inferior de 1 px `rule` por fila. Las filas secundarias (PR, herramientas de un equipo) llevan borde discontinuo y sangría.
- **Una acción principal por pantalla.** Va en un pie de acción: nota flexible a la izquierda y botón `flex:none` a la derecha, para que no se parta.

## Elevation

Ninguna. Sin sombras ni degradados decorativos. Las capas se separan por tono (`paper` → `sheet`) y los controles se marcan con un borde interior de 1 px.

## Shapes

- 4 px en controles y hojas. 2 px en barras, celdas de tiras, filas resaltadas y avisos breves.
- Sin píldoras. Los contadores son un número a lápiz rojo junto a la etiqueta, sin fondo.

## Components

| Componente | Notas |
|---|---|
| Botón principal | `ink` con texto `on-ink`, 44 px. Uno por pantalla. El texto dice la acción exacta: «Confirmar día», «Cerrar diciembre», «Guardar cambios» |
| Botón deshabilitado | Explica qué falta en su propio texto: «Asigna 2 consumos para confirmar», «Cerrar con 3 días sin confirmar» |
| Botón secundario | Transparente con borde `rule` |
| Enlace de acción | Subrayado con offset de 3 px: «Quitar», «Deshacer», «Cancelar» |
| Acción destructiva | Texto y borde `red-pencil`. Siempre con confirmación en línea que diga la consecuencia |
| Pestañas | Inferior de 3 px en `highlighter` para la activa; las demás en `graphite`. Contador a lápiz rojo si hay algo pendiente |
| Filtros | 36 px; el activo con fondo `highlighter` |
| Campos | 44 px, fondo `paper` dentro de una hoja, validación en línea en `red-pencil` bajo el campo |
| Aviso pendiente | Recuadro con borde `red-pencil`, título en rojo y la acción para resolverlo dentro |
| Confirmación | Línea con `highlighter-soft` que usa el mismo verbo que el botón («Confirmar día» → «Día confirmado») |
| Tira del mes | 31 celdas: tinta, rayado, hueco o en blanco según los patrones. El día de hoy se marca con el subrayador en su número |
| Barra con referencia | Barra en tinta sobre pista `rule`, con una raya vertical para la media. Escala común cuando se comparan filas |
| Vista previa imprimible | Hoja A4 (794 px) siempre en claro; `@media print` deja solo la hoja |

## Motion

- Solo como respuesta a una acción (abrir, asignar, confirmar). Nada se anima al cargar.
- **Lápiz → tinta**: `transition: color .5s ease, font-variation-settings .5s ease, background-color .6s ease`, con un retardo escalonado de 6–12 ms por celda o fila al confirmar el día o cerrar el mes.
- `prefers-reduced-motion: reduce` → sin transiciones.

## Responsive

- El corte está en **760 px del contenedor** (`container-type: inline-size` en la raíz, `@container (max-width: 760px)`), no del viewport.
- En móvil, la navegación es una barra fija de una línea con desplazamiento horizontal y el borde derecho difuminado (`mask-image: linear-gradient(90deg, #000 82%, transparent)`). Se ocultan la etiqueta «Gestión» y las notas.
- «Mi día»: los días de la semana pasan a pestañas horizontales y cada línea se apila (proyecto, tarea y, debajo, las horas con − / + y el coste).
- Las tablas anchas se desplazan en horizontal dentro de su hoja.

## Do's and Don'ts

**Sí**
- Empezar cada pantalla por la conclusión en una frase, con cifras.
- Mostrar lo provisional con el estilo de lápiz y lo confirmado con el de tinta en cifras, barras y títulos. En los textos se nombra con el vocabulario del dominio (sin confirmar / confirmado para el día, provisional / definitivo para las cifras del mes), nunca con la metáfora: la interfaz no dice «a lápiz», «en tinta» ni «entintar».
- Explicar cada vacío y cada error con lo que pasó y el siguiente paso. El arreglo va donde aparece el problema.
- Explicar las sugerencias con el cálculo («con Copilot 19 habría costado 57,00 $ y con Copilot 39, 117,00 $») y no aplicar nada solo.
- Dar escala común a las barras que se comparan.
- Mostrar el efecto de un cambio antes de aplicarlo («Cuentan desde hoy. Los días confirmados no cambian»).

**No**
- Rojo para algo que no esté pendiente ni sea un error.
- Etiquetas en mayúsculas, «→» en botones, uniones con punto medio, monoespaciada para cifras.
- Tarjetas idénticas en cuadrícula, sombras, degradados decorativos o píldoras.
- Crema + serif + terracota, o negro con un acento ácido.
- Nombres de personas en lo que ven todos o el cliente: el detalle por persona es solo para managers.
- Gráficos que hay que aprender a leer (se descartó un nomograma en Rentabilidad): mejor una lista ordenada con su definición.

## Known Gaps

- **Escala tipográfica**: `visual-direction.md` define 14 / 16 / 20 / 28 / 40 y el prototipo añade 13, 15, 18 y 36. Hay que decidir en P2.1 si se consolida.
- **Ejes de Recursive en Fontsource**: hay que verificar `CASL` y `MONO`.
- **Estados de foco**: el prototipo usa `outline: 2px solid currentColor; outline-offset: 2px`. No hay un estilo propio para `:hover` en filas.
- **Unidad de trabajo** (D91): la ficha de la issue (`WorkItem.dc.html`), Eficiencia (`Efficiency.dc.html`), Tu semana (en `Home.dc.html`) y la statusline y el comentario de la PR (en `EmptyStates.dc.html`) ya están en el prototipo, pero sin versión móvil propia: usan la barra superior y tablas con desplazamiento horizontal.
- **Dudas abiertas** que afectan a pantallas (en `docs/progress.md`): si los días sin confirmar bloquean el cierre de mes.

## Iteration Guide (shadcn/ui en P2.1)

1. Estilo base: **`lyra`** (radio de 0–4 px, aristas limpias, sin elevación). Después, subir la altura de los controles a 44 px y cambiar todas a la vez.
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
