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
    display: { size: 28px, line: 34px, weight: 650, tracking: -0.015em, use: "título de pantalla; en móvil o con más de 64 caracteres, figure" }
    figure:  { size: 22px, line: 28px, weight: 650, use: "cifra grande" }
    title:   { size: 17px, line: 24px, weight: 650, use: "título de hoja" }
    body:    { size: 15px, line: 22px, weight: 400, use: "texto, filas, controles" }
    caption: { size: 13px, line: 18px, weight: 400, use: "metadatos, cabeceras de tabla, leyendas, notas" }
    tick:    { size: 12px, line: 16px, weight: 400, use: "ejes de días" }
    brand:   { size: 20px, line: 28px, weight: 650, use: "solo el logotipo" }
  weights: "400 y 650; ningún otro"
rounded: { sheet: 6px, control: 4px, mark: 2px }
spacing:
  page-padding: "32px 32px 48px (móvil: 20px 16px 48px)"
  block-gap: 24px
  sheet-inset: "24px (móvil: 16px)"
  row-padding: "10px arriba y abajo; dos líneas como mucho"
  content-max: 1360px
  sidebar: { expanded: 240px, collapsed: 56px }
  aside: "320px; el detalle de una lista, 30 % (mínimo 320px)"
breakpoints:
  viewport: { mobile: "< 768: menú en un panel", compact: "768–1099: barra plegada al entrar", wide: "≥ 1100: barra desplegada, recuerda la elección" }
  page-container: { "@xl": "576px: tablas completas y filtros en línea", "@4xl": "896px: columna de al lado y detalle", "@beside": "1100px: todas las columnas de una lista con su detalle al lado" }
controls: { height: 36px, coarse-pointer: 44px }
elevation: none
---

# DESIGN.md — Forge

Especificación visual de la SPA (`web/`) para personas y agentes. Los valores de arriba y `web/src/styles.css` dicen lo mismo; si cambia uno, cambia el otro. El porqué de cada pantalla está en `docs/design/visual-direction.md`. El prototipo (`docs/design/prototype/`) es el punto de partida, no la referencia: desde D207 manda la aplicación.

## Overview

Forge es un **cuaderno de trabajo**, un libro de obra. Una cifra está **a lápiz** mientras es provisional y pasa **a tinta** cuando alguien la confirma o se cierra el mes. El elemento que une el producto es **el trazo de la issue**: sus sesiones sobre un calendario, en Tu trabajo, Issues, la ficha y Equipo.

Seis reglas, por orden:

1. **Una cosa, una vez.** Si el título lo dice, la entradilla no lo repite; si lo dice la columna, no lo dice la fila. Antes de añadir un texto, se busca cuál sobra.
2. **Una fila, dos líneas como mucho.** Enseña datos, cada uno en su columna, y usa todo el ancho. Lo que explica (qué pasó, por qué, qué hacer) va en su detalle.
3. **Una respuesta, una acción.** Si varias filas esperan lo mismo, se marcan y se responde una vez. Nunca un selector por fila.
4. **La misma pieza para lo mismo.** Una lista es `List`, una tabla de cifras es `Table`, un filtro va en `FilterBar`, un estado es `Status`. No se escriben variantes en una pantalla.
5. **Primero la conclusión.** El título de la pantalla es el hallazgo, con cifras. Debajo, las pruebas.
6. **La metáfora tiene función.** Rayado, letra a mano, subrayador y rojo significan algo. Nada se pone de adorno.

Interfaz en español (es-ES): `1.234,56 €`, `3 h 20`, `64 %`, con espacio duro entre cifra y unidad.

## Colors

| Token | Uso | Nunca |
|---|---|---|
| `paper` | Fondo de la app | Una caja dentro de una hoja |
| `sheet` | Hojas, controles y lo que flota (menús, paneles). Las capas se distinguen por tono | Sombras |
| `ink` | Texto, lo confirmado, botón principal | — |
| `graphite` | Lo secundario y lo provisional | Texto principal |
| `red-pencil` | **Pendiente, error o umbral fijo**: contadores del menú, «Sin tarea», herramienta en pausa, campo inválido, contexto ≥ 70 %, una issue a más de 2× lo normal | Categoría, gasto del mes, «mucho» sin umbral |
| `highlighter` | **Dónde estás**: hoy, la pantalla del menú, la opción o la pestaña elegida | Decoración, botones |
| `highlighter-soft` | Fila elegida (la del detalle), marcada o recién cambiada | Fondos de sección |
| `rule` | Reglas entre filas y borde de los controles | — |
| `track` | Pista de una barra, hueco de carga, botón desactivado, laborable sin uso | — |
| `pencil-ink` | El rayado de lo que sigue en curso | Texto |

- Solo dos colores significan algo: el lápiz rojo y el subrayador. Lo demás es tinta y grafito.
- Contraste AA (≥ 4,5:1) en claro y en oscuro, también sobre `highlighter-soft`. Lo mide `web/e2e/audit.ts`.
- **Oscuro = «plano azul»**: la misma hoja de noche. Sigue al sistema.
- **El informe de cliente** va siempre en claro: es papel.
- Los repartos usan tonos de `ink` (100, 66, 42 y 24 %); «Otros», en `rule`.

### Patrones

| Patrón | Significa |
|---|---|
| Relleno en tinta | Entregado, confirmado o cerrado |
| Rayado (`hatch-fine`) | En curso o sin confirmar |
| Cuadro hueco con borde en tinta | Se cerró sin confirmar |
| Relleno en `track` | Laborable sin actividad |
| Barra o cifra en rojo | Supera un umbral |
| Subrayador en un eje (`today`) | Hoy |
| Letra a mano (`handwritten`) | Una nota que lee el dato de su fila |

## Typography

Una sola familia, **Recursive** (variable, OFL), autoalojada (`@fontsource-variable/recursive/full.css`). La escala está en el frontmatter y tiene una utilidad por paso (`type-display`, `type-figure`, `type-title`, `type-body`, `type-caption`, `type-tick`). Sin tamaños intermedios y con dos pesos.

- `pencil` (`CASL 1`, grafito) para cifras provisionales; `handwritten` (`CASL 1`, `CRSV 1`, inclinada) solo para notas; `mono` para código, rutas, comandos y nombres de modelo sin identificar.
- `num` para toda cifra en columna: tabular, a la derecha y sin partirse.
- Los títulos van siempre en tinta y **sin punto final**.
- Lo que no se debe partir lleva espacio duro: `lunes 21`, `4,37 €`, `7 h 30`. Un código corto con guiones (`HIB-LT-04512`) no se parte en un título.

## Layout

Todas las pantallas tienen la misma anatomía y salen de `web/src/components/page.tsx`:

1. **Barra lateral** (`ui/sidebar`, de shadcn): 240 px, plegable a iconos con su botón o `Ctrl B`. Grupos: Tu trabajo, Issues, Equipo y Horas; Gestión; al pie, Ajustes y la persona (con cerrar sesión). Lo pendiente es un número en rojo a la derecha; plegada, un punto. En el móvil es un panel que abre la barra superior, que dice en qué pantalla estás.
2. **`PageHeader`**: de qué periodo o de dónde (`context`), el título y, solo si añade algo, una frase. Las acciones, a la derecha; en móvil, debajo y a lo ancho.
3. **`FilterBar`**, si se filtra: primero periodo o alcance (`Segmented`), después los filtros. Siempre entre la cabecera y la primera hoja.
4. **Hojas** (`Section`), separadas 24 px y nunca una dentro de otra. Título y, en la misma línea, su leyenda, una nota breve o su acción.
5. A la derecha, una de dos, y las dos **acompañan al desplazarse**:
   - **`Columns`**: lo que va con la lista (el mes, el gasto, cerrar). Si es más alta que la ventana, primero se deja leer hasta el final. Con menos de 896 px baja, salvo lo que pide una acción (`First`), que sube.
   - **`ListDetail`**: el detalle de la fila elegida.

El único margen entre bloques son esos 24 px: ningún bloque trae margen propio. Las filas y las tablas van de borde a borde de su hoja y llevan el margen dentro, así sus reglas y su fondo cruzan la hoja entera.

### Lista y detalle

Cómo se enseña más de una fila (`ListDetail`). Sustituye a los desplegables: una fila nunca se abre debajo de sí misma, ni hay una hoja dentro de otra.

- A la izquierda, la lista densa; a la derecha, el detalle de la fila elegida, resaltada. Sin elegir nada está la primera, o la que tiene un problema: el panel nunca está vacío.
- El detalle dice de dónde es, su nombre, la nota que lo lee, sus partes (`DetailBlock`, `DetailRow`) y lo que se puede hacer. Si no cabe, se desplaza por dentro.
- Con menos de 896 px, el detalle es un panel que se abre al pulsar la fila y se cierra.
- Lo que tiene pantalla propia (una issue) no lleva panel: la fila abre su ficha. Su nota está tras un icono, para leerla sin salir.

### Responder

Lo que espera una decisión es una cola (`Queue`): una casilla por fila y **una sola acción** en la cabecera («Asignar a…», «Asignar 3 a…», «Asignar todo a…»). Está marcada la primera; al responder, se marca la siguiente. Así, responder una a una no cuesta más que con un selector por fila, y responder varias cuesta lo mismo que una. Lo respondido en esta visita se queda en su sitio con su respuesta.

### Listas y tablas

- **`List`**: filas con varias cosas dentro. Una rejilla común y cada fila una subrejilla: las columnas casan entre filas y grupos sin medidas fijas. Declara sus columnas para página ancha, media y móvil.
- **`Table`**: cifras que se comparan. En móvil esconde las columnas `wide`.
- **Cabecera de grupo**: nombre y total sobre una regla en tinta. La última fila no lleva regla.

## Components

| Componente | Reglas |
|---|---|
| `Button` | `primary` (tinta, **uno por pantalla**), `secondary` (borde), `ghost` (iconos y salidas: «Cancelar»), `link` (dentro de un texto), `danger` (siempre tras confirmar en línea). El texto dice la acción: «Confirmar el jueves 17» |
| Botón desactivado | Mantiene su nombre; el motivo, al lado, en una línea |
| `CallToAction` | Lo que hay que saber y su botón: apilados en la columna de al lado y en móvil, en línea si hay ancho |
| `Segmented` | Opciones excluyentes y pocas (periodo, alcance, detalle). La elegida, con subrayador |
| `FilterBar` y sus filtros | Un filtro sin elegir dice qué filtra («Cliente»); elegido, su valor en negrita con una ✕. Con pocas opciones, un menú; con 8 o más, un `Command`. Con uno o más, «Limpiar». Con menos de 576 px, un botón «Filtros (2)» que abre un panel desde abajo. Todo va en la URL |
| `Command` (cmdk) y `Picker` | Elegir de una lista larga o que se busca: tareas, modelos, clientes. Si lo escrito no existe y se puede crear, se crea ahí («Crear el cliente «…»») |
| `Checkbox` | Marcar filas de una cola. A medias si solo hay algunas |
| `NativeSelect` | Los desplegables de un formulario. El `Select` de Radix no se usa: inyecta estilos en línea que la CSP bloquea |
| `Tabs` | Subrayado con el subrayador. Un número en rojo si hay algo pendiente dentro |
| `RowMenu` | Lo que se puede hacer con una fila, tras «⋯». Si es una sola cosa, un enlace junto a su dato |
| `Status` | Cuadro y palabra: rojo si pide algo, tinta si va bien, hueco si no dice nada |
| `Hint` y `Term` | Definiciones: un icono de ayuda en la cabecera o un término con subrayado de puntos. Se abren al pasar, al enfocar y al tocar. Sustituyen a los párrafos que explican una tabla |
| `Dialog` | Un formulario corto o una confirmación (`alert`) que diga la consecuencia. Nunca un formulario que se abre dentro de la hoja |
| `toast` | Lo que acaba de pasar, sin mover la página. El último sustituye al anterior |
| `CopyField` | Un comando que se pega en una terminal, con su botón |
| `Breadcrumb` | De qué lista cuelga la pantalla |
| `Kbd` | Una tecla, en una ayuda |
| `Notice` | El resultado que tiene que seguir a la vista en su hoja |
| `Empty` | Qué pasa y el siguiente paso con su botón. El porqué, solo si no se sobreentiende |
| `Loading`, `LoadFailed` | El hueco de unas filas, quieto; qué no se pudo cargar y «Reintentar» |
| Trazo de la issue | `components/issue-trace.tsx`. Ver `visual-direction.md` |

## Motion

Solo como respuesta a una acción. **Lápiz → tinta** (`pen`) al confirmar el día o cerrar el mes, escalonado de 6 a 12 ms por celda. Nada se anima al cargar. `prefers-reduced-motion` lo quita todo.

## Responsive

- La ventana decide el **menú** (768 y 1100 px); la **página** decide todo lo demás con *container queries* (576 y 896 px), así que plegar el menú aprovecha el ancho que deja.
- El tamaño de los controles lo decide el dedo, no el ancho: 36 px con ratón y 44 px con `pointer: coarse`.
- En móvil la fila sigue teniendo dos líneas: qué es y lo que decide (el coste, el estado). Lo demás está en su detalle o en su ficha.
- Nada se desplaza en horizontal salvo una fila de pestañas que no cabe.

## Accesibilidad

- Foco de 2 px en tinta. Una fila entera se pulsa con un solo enlace o botón estirado (`after:absolute after:inset-0`), con un solo foco.
- Los dibujos llevan `aria-hidden` y, al lado, su texto en `sr-only`.
- `modal={false}` en paneles, diálogos y menús: el modo modal de Radix inyecta estilos que la CSP no admite. Mientras hay uno abierto, la app de detrás queda `inert`.

## Do's and Don'ts

**Sí**: dar escala común a las barras que se comparan; explicar cada sugerencia y no aplicar nada solo; decir el efecto de un cambio antes de aplicarlo; nombrar el estado con las palabras del dominio (sin confirmar, confirmado, provisional, definitivo).

**No**: cajas de aviso o banners (lo pendiente se marca donde está); tarjetas idénticas en cuadrícula, sombras, degradados o píldoras; mayúsculas de adorno, «→» en botones o puntos medios; pies que explican lo evidente; la metáfora en los textos («a lápiz», «en tinta»); nombres de personas en lo que ven todos o el cliente.

## Comprobar un cambio

```
FORGE_LAUNCH_DATE=2026-09-01 make dev   # entorno local con historia
make demo                               # datos de un equipo entero (borra la BD local)
make audit                              # cada pantalla en 7 anchos, claro y oscuro
```

`make audit` guarda las capturas en `web/e2e/.audit/` y falla si algo desborda, se corta, se solapa, se desplaza por dentro sin querer, no llega a AA, se sale de la escala tipográfica, es pequeño para el dedo o escribe un error en la consola. No sustituye a mirarlo.
