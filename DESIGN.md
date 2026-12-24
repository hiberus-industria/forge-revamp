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
    highlighter-soft: "rgba(233,221,98,.28)"
    rule: "#D3DACD"
    track: "#E2E7DD"
    pencil-ink: "#46506A"
  dark:
    paper: "#141A29"
    sheet: "#1B2335"
    ink: "#E4E9E0"
    on-ink: "#141A29"
    graphite: "#9AA3B2"
    red-pencil: "#F08A72"
    highlighter: "rgba(217,204,90,.38)"
    highlighter-soft: "rgba(217,204,90,.10)"
    rule: "#2C3650"
    track: "#283249"
    pencil-ink: "#B4BDCE"
typography:
  family: "Recursive"
  axes: { CASL: "0 tinta (UI y títulos) | 1 lápiz (cifras provisionales y notas)", CRSV+slnt: "solo notas escritas a mano", MONO: "1 solo para código" }
  numbers: "tabular-nums, alineadas a la derecha, es-ES"
  scale:
    headline: { size: 22px, line: 28px, weight: 650, tracking: -0.01em, use: "titular de la página: el mismo tamaño en todas" }
    figure:  { size: 22px, line: 28px, weight: 650, use: "cifra grande" }
    title:   { size: 17px, line: 24px, weight: 650, use: "título de hoja" }
    body:    { size: 15px, line: 22px, weight: 400, use: "texto, filas, controles" }
    caption: { size: 13px, line: 18px, weight: 400, use: "metadatos, cabeceras de tabla, leyendas, notas" }
    tick:    { size: 12px, line: 16px, weight: 400, use: "ejes de días" }
    brand:   { size: 20px, line: 28px, weight: 650, use: "solo el logotipo" }
  weights: "400 y 650; ningún otro"
rounded: { sheet: 6px, control: 4px, mark: 2px }
spacing:
  bar: "56px, fija arriba"
  page-padding: "24px 32px 96px (móvil: 20px 16px 96px)"
  block-gap: 20px
  sheet-inset: "24px (móvil: 16px)"
  row-padding: "10px arriba y abajo; dos líneas como mucho"
  content-max: 1360px
  sidebar: { expanded: 240px, collapsed: 56px }
  aside: 320px
breakpoints:
  viewport: { mobile: "< 768: menú en un panel", compact: "768–1099: barra plegada al entrar", wide: "≥ 1100: barra desplegada, recuerda la elección" }
  page-container: { "@xl": "576px: tablas completas y filtros en línea", "@4xl": "896px: columna de al lado y todas las columnas de una lista" }
controls: { height: 36px, coarse-pointer: 44px }
elevation: none
---

# DESIGN.md — Forge

Especificación visual de la SPA (`web/`) para personas y agentes. Los valores de arriba y `web/src/styles.css` dicen lo mismo; si cambia uno, cambia el otro. El porqué de cada pantalla está en `docs/design/visual-direction.md`. El prototipo (`docs/design/prototype/`) es el punto de partida, no la referencia: manda la aplicación (D207).

## Overview

Forge es un **cuaderno de trabajo**, un libro de obra. Lo que está sin confirmar va **a lápiz** y pasa **a tinta** cuando alguien lo confirma o cierra el mes; los totales de un mes abierto ya van en tinta, salvo en el borrador del informe. El elemento que une el producto es **el trazo de la issue**: sus sesiones sobre un calendario, en Tu trabajo, Issues, la ficha y Equipo.

Siete reglas, por orden:

1. **Una cosa, una vez.** Si el título lo dice, la entradilla no lo repite; si lo dice la columna, no lo dice la fila. Antes de añadir un texto, se busca cuál sobra.
2. **Una fila, dos líneas como mucho.** Enseña datos, cada uno en su columna, y usa todo el ancho. Lo que explica (qué pasó, por qué, qué hacer) va en su detalle.
3. **Cada acción, en su sitio.** Según a qué afecta: la página, una hoja, una fila o lo marcado. Nunca un control por fila que repite la misma pregunta.
4. **La misma pieza para lo mismo.** Una lista es `List`, una tabla de cifras es `Table`, un filtro va en `FilterBar`, un estado es `Status`. No se escriben variantes en una pantalla.
5. **Primero la conclusión.** El título de la pantalla es el hallazgo, con cifras. Debajo, las pruebas.
6. **Nada se mueve al navegar.** La barra, el titular, el ancho y la columna de al lado están siempre en el mismo sitio, tenga la pantalla lo que tenga. Solo Primeros pasos tiene otro marco (D221).
7. **La metáfora tiene función.** Rayado, letra a mano, subrayador y rojo significan algo. Nada se pone de adorno.

Interfaz en español (es-ES): `1.234,56 €`, `3 h 20`, `64 %`, con espacio duro entre cifra y unidad.

## Colors

| Token | Uso | Nunca |
|---|---|---|
| `paper` | Fondo de la app | Una caja dentro de una hoja |
| `sheet` | Hojas, controles, menús, listas flotantes y diálogos. Un panel que entra desde un borde va en `paper`; el aviso, la ayuda y la barra flotante, en `ink`. Las capas se distinguen por tono | Sombras |
| `ink` | Texto, lo confirmado, botón principal | — |
| `graphite` | Lo secundario y lo provisional | Texto principal |
| `red-pencil` | **Pendiente, error o umbral fijo**: contadores del menú, «Sin tarea», herramienta sin telemetría, campo inválido, sesión con contexto alto (3 o más llamadas ≥ 70 %), una issue a más de 2× lo normal | Categoría, gasto del mes, «mucho» sin umbral |
| `highlighter` | **Dónde estás**: hoy, la pantalla del menú, el paso actual, la opción o la pestaña elegida | Decoración, botones |
| `highlighter-soft` | Fila elegida (la del detalle), marcada o recién cambiada | Fondos de sección |
| `rule` | Reglas entre filas y borde de los controles | — |
| `track` | Pista de una barra, hueco de carga, botón desactivado, laborable sin uso | — |
| `pencil-ink` | El rayado de lo que sigue en curso | Texto |

- Solo dos colores significan algo: el lápiz rojo y el subrayador. Lo demás es tinta y grafito.
- Contraste AA (≥ 4,5:1) en claro y en oscuro, también sobre `highlighter-soft`. Lo mide `web/e2e/audit.ts`.
- **Oscuro = «plano azul»**: la misma hoja de noche. Sigue al sistema salvo que la persona elija Claro u Oscuro en su menú (D210).
- **El informe de cliente** va siempre en claro: es papel.
- Los repartos usan tonos de `ink` (100, 66, 42 y 24 %); «Otros», en `rule`.

### Patrones

| Patrón | Significa |
|---|---|
| Relleno en tinta | Entregado, confirmado o cerrado |
| Rayado (`hatch-fine`) | En curso o sin confirmar |
| Cuadro hueco con borde en tinta | Se cerró, o se va a cerrar, sin confirmar |
| Relleno en `track` | Laborable sin actividad |
| Barra o cifra en rojo | Supera un umbral |
| Subrayador en un eje (`today`) | Hoy |
| Letra a mano (`handwritten`) | La nota de una issue, en su ficha |

## Typography

Una sola familia, **Recursive** (variable, OFL), autoalojada (`@fontsource-variable/recursive/full.css`). La escala está en el frontmatter y tiene una utilidad por paso (`type-headline`, `type-figure`, `type-title`, `type-body`, `type-caption`, `type-tick`). Sin tamaños intermedios y con dos pesos.

- `pencil` (`CASL 1`, grafito) para cifras provisionales; `handwritten` (`CASL 1`, `CRSV 1`, inclinada) solo para notas; `mono` para código, rutas, comandos y nombres de modelo sin identificar.
- `num` para toda cifra en columna: tabular, a la derecha y sin partirse.
- **Un tamaño por papel**, el mismo en todas las pantallas: 22 el titular y la cifra grande, 17 el título de una hoja o de un diálogo y el resumen del informe, 15 todo lo que se lee en una fila, 13 su segunda línea, las cabeceras de columna (salvo el nombre del tipo en la tabla de Equipo, 15 en 650), las leyendas y las notas, 12 los ejes, las teclas, las iniciales y los números de paso. Ningún texto cambia de tamaño por ser largo.
- **650** para títulos, cabeceras de grupo, botones (salvo `ghost`, `link`, el del orden de una lista y, en la barra flotante, todos menos «Asignar a…»), contadores, lo elegido (pantalla, paso, pestaña, opción o filtro), lo respondido en Catálogo, las cifras en rojo de Equipo (no su variación, que va debajo), lo que va en rojo en el mes de Horas, el total del informe y la cifra que manda en cada fila (una; en las sesiones de la ficha, también el contexto alto). El nombre de una fila va en 400, salvo el del proyecto en el informe.
- Los títulos van siempre en tinta y **sin punto final**.
- Lo que no se debe partir lleva espacio duro: `lunes 21`, `4,37 €`, `7 h 30`. Un código corto con guiones (`HIB-LT-04512`) no se parte en un título.

## Layout

Todas las pantallas, salvo Primeros pasos, tienen la misma anatomía y salen de `web/src/components/page.tsx`:

1. **Barra lateral** (`ui/sidebar`, de shadcn): 240 px, plegable a iconos (`Ctrl B`). Arriba, **Buscar** (`Ctrl K`); después, Tu trabajo, Issues, Equipo y Horas; Gestión; al pie, Ajustes y la persona. Lo pendiente es un número en rojo a la derecha (en tinta, en la pantalla en la que estás); plegada, un punto. En el móvil es un panel.
2. **Barra de la página**, fija arriba: el botón del menú, el nombre de la pantalla (en un detalle, el enlace a su lista y su nombre corto; en un proyecto, su cliente) y el periodo, si lo hay (en Cierre de mes y Salud, la fecha de hoy); en Tu trabajo e Issues, la semana o el mes van bajo el titular. Solo dice dónde se está: va de borde a borde, como el menú, aunque el contenido se centre. Mide siempre 56 px.
3. **Cabecera** (`PageHeader`): el titular en una línea, otra debajo, que ocupa su sitio aunque no haya nada que decir, y a la derecha las acciones de la página, alineadas con el borde del contenido. Los botones no suman alto. Mientras llega el dato, su hueco mide lo mismo. Desde 896 px de página, un titular largo se recorta a una línea y el nombre de una ficha, a dos; con menos ancho se leen enteros (en el titular de Proyectos, el nombre del proyecto va siempre recortado a 48 caracteres).
4. **`FilterBar`** o pestañas, si las hay: 36 px. Primero periodo o alcance (`Segmented`), después los filtros y, al final, el orden (`SortMenu`).
5. **Hojas** (`Section`), separadas 20 px y nunca una dentro de otra. Título y, en la misma línea, su leyenda, una nota breve o su acción. Una lista llega hasta el borde de su hoja: la última fila, también resaltada, acaba donde acaba la hoja.
6. **`Columns`** si algo acompaña a lo principal: a la derecha, 320 px, y sigue al desplazarse. Con menos de 896 px baja, salvo lo que pide una acción (`First`), que sube.

Todo mide lo mismo en esas pantallas (1360 px como mucho), también el informe y Ajustes. El sitio de la barra de desplazamiento se reserva siempre (`scrollbar-gutter`): sin eso, la página salta 15 px entre una pantalla larga y una corta. Lo comprueba `e2e/shell.spec.ts`.

### Primeros pasos

`/onboarding` tiene su propio marco (`StepsShell`, D221), sin barra lateral ni barra de página. Arriba, de borde a borde y en 56 px, la marca y la salida («Terminar más tarde»); debajo, una columna centrada de 720 px como mucho con los pasos en una línea, el titular con su entradilla y **una hoja por paso**, con su botón de seguir al pie. Un paso hecho lleva ✓; el actual, el subrayador; el que no toca, bloqueado. Con menos de 672 px quedan los números: el del actual lo dice el titular. Tipografía, colores y componentes son los de las demás.

### Dónde va cada acción

| Afecta a | Dónde | Ejemplo |
|---|---|---|
| La página | A la derecha de su titular, que es lo que nombra aquello sobre lo que actúan. En móvil, solo el icono, si lo lleva («Hoy» conserva su texto) | Sincronizar, Guardar PDF, Añadir dispositivo |
| Una hoja | En su cabecera, un botón | Nuevo cliente, Pedir relectura |
| Una fila | Tras «⋯», en la última columna, **siempre**, aunque sea una sola cosa (`RowMenu`), salvo «Deshacer» en lo recién descartado de Catálogo | Renombrar…, Cambiar el precio…, Deshacer la asignación |
| Lo marcado | En la **barra flotante** (`SelectionBar`), que solo existe mientras hay algo marcado | Asignar a…, Descartar |

- Lo que pide un dato o confirmar abre un diálogo y, en un menú o en la barra flotante, acaba en «…»; un botón de página o de hoja no lo lleva. Nada se edita dentro de la hoja, salvo las horas, la clave de Redmine, que se pega donde falta, y el motivo al reabrir un mes.
- Un enlace que lleva a otro sitio no es una acción: va en su dato.
- **La barra flotante es solo para marcar varias cosas y hacer lo mismo con todas**: Sin tarea en Horas, modelos y proyectos por decidir y Otros de Redmine. En la página solo hay una selección: marcar en otra lista suelta la anterior. Se va con la ✕, con Esc o al terminar.
- Dar de alta algo que falta al elegirlo (un cliente) es la última opción de la lista, «Nuevo cliente…», y abre el mismo diálogo que su botón, con lo ya escrito.

### Dónde se explica una fila

Según cuánto haya que contar, no siempre igual:

| Hay | Cómo | Dónde |
|---|---|---|
| Mucho, y se vuelve a ello | **Ficha** con su dirección | Una issue, un proyecto |
| Una frase y un par de datos | **Acordeón** (`ui/accordion`): se abre en su sitio, sin caja ni fondo, uno cada vez | Salud |
| Una sola nota | Un icono que la enseña al pasar o al tocar (`Hint`) | La nota de una issue |
| Pocas cosas, y todas importan | Se enseñan enteras, una hoja cada una | Tus dispositivos |

### Listas y tablas

- **`List`**: filas con varias cosas dentro. Una rejilla común y cada fila una subrejilla: las columnas casan entre filas y grupos sin medidas fijas. Declara sus columnas para página ancha, media y móvil.
- **`Table`**: cifras que se comparan. En móvil esconde las columnas `wide`.
- **Cabecera de grupo**: nombre y total sobre una regla en tinta. La última fila no lleva regla.

## Components

| Componente | Reglas |
|---|---|
| `Button` | `primary` (tinta, **uno por hoja**; en Primeros pasos, «Ir a Tu trabajo» sigue desactivado mientras se pide la clave), `secondary` (borde), `ghost` (iconos y salidas: «Cancelar»), `link` (dentro de un texto), `danger` (siempre dentro de un diálogo que dice la consecuencia). El texto dice la acción: «Confirmar el jueves 17» |
| Botón desactivado | Mantiene su nombre, salvo mientras espera («Confirmando…», «Comprobando…», «Esperando a tu dispositivo…»); el motivo, al lado, en una línea (en Horas, la cabecera «Sin tarea» en rojo) |
| `ButtonGroup` | Lo mismo en varias direcciones: anterior, hoy, siguiente |
| `Badge` | Una condición de lo que nombra («interno», «archivado»), sin color |
| `Figures` | Datos con su cifra, uno por línea, en las hojas de al lado |
| `CallToAction` | Lo que hay que saber y su botón: apilados en la columna de al lado y en móvil, en línea si hay ancho |
| `Segmented` | Opciones excluyentes y pocas (periodo, alcance, detalle, sistema). La elegida, con subrayador |
| `FilterBar` y sus filtros | Un filtro sin elegir dice qué filtra («Cliente»); elegido, su valor en negrita con una ✕. Con pocas opciones, un menú; con 8 o más, un `Command`. Con uno o más, «Limpiar». Con menos de 576 px, un botón «Filtros (2)» que abre un panel desde abajo. Todo va en la URL |
| `Command` (cmdk) | Elegir de una lista larga o que se busca: el buscador, los filtros largos y, en la barra flotante (`Picker`), tareas, modelos y clientes; en un diálogo, el cliente de un proyecto |
| `Checkbox` | Marcar filas. A medias si solo hay algunas |
| `NativeSelect` | Los desplegables de un formulario y, en el Informe, el cliente y el mes, que siempre tienen valor. El `Select` de Radix no se usa: inyecta estilos en línea que la CSP bloquea |
| `Tabs` | Subrayado con el subrayador. Un número en rojo si hay algo pendiente dentro |
| `Status` | Cuadro y palabra: rojo si pide algo, tinta si va bien, hueco si no dice nada |
| `Hint` y `Term` | Definiciones: un icono de ayuda en la cabecera o un término con subrayado de puntos. Se abren al pasar, al enfocar y al tocar. Sustituyen a los párrafos que explican una tabla |
| `Dialog` | Un formulario corto o una confirmación (`alert`) que diga la consecuencia. Dentro de la hoja, solo la clave de Redmine y el motivo al reabrir un mes |
| `toast` | Lo que acaba de pasar, sin mover la página. El último sustituye al anterior |
| `CopyField` | Un comando que se pega en una terminal, con su botón |
| `InstallGuide` | Cómo se instala Forge: un sistema cada vez, empezando por el del navegador; dónde se pega (en Windows, PowerShell) y su comando. La misma en Primeros pasos y en Ajustes |
| `Kbd` | Una tecla, en una ayuda |
| `Notice` | El resultado que tiene que seguir a la vista en su hoja |
| `Empty` | Qué pasa y el siguiente paso con su botón. El porqué, solo si no se sobreentiende |
| `Loading`, `LoadFailed` | El hueco de unas filas, quieto; qué no se pudo cargar y «Reintentar», solo si no hay nada que enseñar (D220). Dentro de un `Command`, `CommandFailed`: lo mismo, con «Reintentar» como una opción más |
| Trazo de la issue | `components/issue-trace.tsx`. Ver `visual-direction.md` |

## Motion

Solo como respuesta a una acción. **Lápiz → tinta** (`pen`) al confirmar el día, 110 ms por fila, y al cerrar el mes, 6 ms por celda (máximo 1,2 s). Nada se anima al cargar. `prefers-reduced-motion` lo quita todo.

## Responsive

- La ventana decide el **menú** (768 y 1100 px), lo que cabe en la barra de la página (el nombre corto desde 768 px y el periodo desde 1024) y si un botón de la página o de la barra flotante va solo con su icono (por debajo de 768); la **página** decide todo lo demás con *container queries* (576 y 896 px; 768 para poner los dispositivos en dos columnas y 672 para los nombres de los pasos), así que plegar el menú aprovecha el ancho que deja.
- El tamaño de los controles lo decide el dedo, no el ancho: 36 px con ratón y 44 px con `pointer: coarse`.
- En móvil la fila sigue teniendo dos líneas: qué es y lo que decide (el coste, el estado). Lo demás está en su detalle o en su ficha. Hay una línea más en las tablas de Equipo, donde el resto de cifras baja bajo el nombre, y en los días por persona de Cierre de mes, con sus avisos enteros.
- Nada se desplaza en horizontal salvo una fila de pestañas que no cabe y, en Privacidad, el JSON de un uso.

## Accesibilidad

- Foco de 2 px en tinta. Una fila entera se pulsa con un solo enlace o botón estirado (`after:absolute after:inset-0`), con un solo foco.
- Los dibujos llevan `aria-hidden` y, al lado, su texto en `sr-only`.
- `modal={false}` en paneles, diálogos y menús: el modo modal de Radix inyecta estilos que la CSP no admite. Mientras hay un panel o un diálogo abierto, la app de detrás queda `inert`; con un menú, no.

## Do's and Don'ts

**Sí**: dar escala común a las barras que se comparan; explicar cada sugerencia y no aplicar nada solo; decir el efecto de un cambio antes de aplicarlo; nombrar el estado con las palabras del dominio (sin confirmar, confirmado, provisional, definitivo).

**No**: cajas de aviso o banners (lo pendiente se marca donde está); tarjetas idénticas en cuadrícula, sombras, degradados o píldoras; mayúsculas de adorno, «→» en botones o puntos medios; pies que explican lo evidente; la metáfora en los textos («a lápiz», «en tinta»); nombres de personas en lo que ven todos o el cliente.

## Comprobar un cambio

```
FORGE_LAUNCH_DATE=2026-09-01 make dev   # entorno local con historia
make demo                               # datos de un equipo entero (borra la BD local)
make audit                              # cada pantalla en 7 anchos en claro y 2 en oscuro
```

`make audit` guarda las capturas en `web/e2e/.audit/` y falla si algo desborda, se corta, se solapa, se desplaza por dentro sin querer, no llega a AA, se sale de la escala tipográfica, es pequeño para el dedo o escribe un error en la consola. No sustituye a mirarlo.
