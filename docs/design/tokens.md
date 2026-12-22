# Tokens de diseño

Valores exactos que usa el prototipo (`docs/design/prototype/`), listos para pasarlos al tema de `web/` en P2.1a. El porqué de cada uno está en `visual-direction.md`; aquí solo están los valores.

## Color

| Token | Claro | Oscuro | Uso |
|---|---|---|---|
| `paper` | `#ECF0E8` | `#141A29` | Fondo de la app |
| `sheet` | `#F8FAF6` | `#1B2335` | Superficies (hojas). Capas por tono, sin sombras |
| `ink` | `#1C2541` | `#E4E9E0` | Texto, cifras confirmadas o cerradas, botón principal |
| `on-ink` | `#F8FAF6` | `#141A29` | Texto sobre `ink` (botón principal) |
| `graphite` | `#5E6672` | `#9AA3B2` | Lo provisional y lo secundario: notas al margen, cabeceras de tabla, mes abierto |
| `red-pencil` | `#B23A2A` | `#F08A72` | Pendiente, error o umbral de aviso fijo (lista en `visual-direction.md` § Color). Nunca como color de categoría ni para «mucho» sin umbral |
| `highlighter` | `#E9DD62` | `rgba(217,204,90,.38)` | Hoy, elemento activo de la navegación, filtro o pestaña seleccionados |
| `highlighter-soft` | `rgba(233,221,98,.38)` | `rgba(217,204,90,.16)` | Fondo de fila seleccionada o recién cambiada, avisos de éxito |
| `rule` | `#D3DACD` | `#2C3650` | Pautas, bordes de controles, separadores |

Reglas:

- El texto sobre el subrayador siempre es `ink`, también en oscuro.
- El **informe de cliente** se pinta siempre con la paleta clara, aunque la app esté en oscuro: es papel.
- Gráficos: tintas (`ink` con opacidades 1 / 0,62 / 0,34 y `graphite`), no colores por categoría.

### Patrones

| Patrón | Valor | Uso |
|---|---|---|
| Rayado a lápiz | `repeating-linear-gradient(135deg, graphite 0 1.2px, transparent 1.2px 5px)` con borde interior de 1 px en `graphite` | Parte sin confirmar dentro de algo en tinta (días, barras, previsión de fin de mes) |
| Subrayador de texto | `linear-gradient(transparent 58%, highlighter 58%, highlighter 92%, transparent 92%)` | Etiqueta del elemento activo de la navegación (no el contador) |
| Pestaña activa | fondo `sheet`, 650 y `box-shadow: inset 0 3px 0 highlighter`, unida a la hoja de debajo | Pestañas de días (Horas) y de sección (Catálogo, Ajustes) |
| Cerrado sin confirmar | Cuadro hueco: `box-shadow: inset 0 0 0 1.5px ink` | Días que se cerraron a lápiz (Cierre de mes) |

## Tipografía

Una sola familia: **Recursive** (variable, OFL), autoalojada en la app. En el prototipo se carga de Google Fonts con los ejes `slnt, wght, CASL, CRSV, MONO`.

| Uso | Ajuste |
|---|---|
| UI, cifras confirmadas | `font-variation-settings: 'CASL' 0` |
| Lo que va a lápiz (sugerido, provisional, notas al margen) | `font-variation-settings: 'CASL' 1` + color `graphite` |
| Código, rutas, comandos, nombres de modelo | `font-variation-settings: 'MONO' 1` |
| Todas las cifras | `font-variant-numeric: tabular-nums`, alineadas a la derecha, formato es-ES |

Escala: cinco pasos, sin tamaños intermedios. Si dos textos tienen que distinguirse, se separan por un paso entero o por peso y color, no por un píxel.

| Tamaño / interlínea | Peso | Uso |
|---|---|---|
| 40 / 46 | 650, tracking −0,015em | Título de pantalla (`h1`) |
| 28 / 36 | 650 | Cifras grandes («6 h 30») |
| 20 / 28 | 650 / 400 | Título de hoja (`h2`) / entradilla bajo el `h1`, en `graphite` |
| 28 / 36 | 650 | Título de sección que agrupa hojas («Las cifras», «El catálogo») |
| 16 / 24 | 650 / 400 | Título de fila, subtítulo dentro de una hoja y cifra principal de la fila / texto base (24 px = pauta del cuaderno) |
| 14 / 20 | 650 / 400 | Cabecera de grupo / metadatos, notas, cabeceras de tabla, leyendas, ejes |

Pesos: solo 400 y 650.

Excepciones: los números de día de una tira de 31 columnas y de los ejes de días van a 12 / 16; el logotipo «forge» de la navegación, a 24 / 32 en 650; y el informe de cliente (documento A4) mantiene su propia escala de impresión (cliente a 36 / 44, notas a 13 / 20).

Formato: `Intl.NumberFormat('es-ES', { useGrouping: 'always' })`. Sin esta opción, los números de 4 cifras no llevan punto de millar. Euros `1.234,56 €`, dólares `1.234,56 $`, horas `3 h 20`, porcentajes `64 %`.

## Forma y espacio

| Token | Valor |
|---|---|
| Radio | 4 px en controles y hojas; 2 px en barras, celdas y filas resaltadas |
| Sombras | Ninguna. Los bordes de controles son `inset 0 0 0 1px rule` |
| Altura de control | 40 px (botones, chips de filtro, selects, campos); 44 px solo para la acción principal de la cabecera o del pie de una hoja, y para las pestañas |
| Márgenes de página | 40 / 56 / 64 px (arriba, lados, abajo); en móvil, 24 / 16 / 48 px |
| Padding de hoja | 24 px × 28 px; en móvil, 20 px × 16 px |
| Separaciones | 32 px tras la cabecera de la pantalla; 24 px tras la barra de filtros y entre hojas; 48 px antes de un título de sección |
| Ancho máximo del contenido | 1200 px; navegación de 240 px |
| Medida de texto | 760 px en la cabecera |
| Columna de acción de la cabecera | 268 px (240 px de nota al margen + 28 px de relleno de hoja), botón a todo su ancho; 100 % en móvil |
| Separación entre filas | Borde inferior de 1 px `rule` que cruza la fila entera (todas las columnas); la última fila de la tabla, sin borde; discontinuo para filas secundarias (PR, herramientas) |
| Cabecera de grupo | Una fila de una sola celda: 14 / 20 en 650, subtotal en `graphite` 400, enlace opcional a la derecha y regla inferior de 1 px en `ink` |

La implementación de referencia de estos valores es `prototype/forge.css`.

## Movimiento

| Qué | Valor |
|---|---|
| Lápiz → tinta | `transition: color .5s ease, font-variation-settings .5s ease, background-color .6s ease` |
| Paso a tinta escalonado (confirmar el día en Horas, cerrar el mes) | `transition-delay` de 6–12 ms por celda |
| Reducir movimiento | `@media (prefers-reduced-motion: reduce)`: sin transiciones |

## Móvil

- Corte a **760 px de ancho del contenedor** (`container-type: inline-size` en la raíz y `@container (max-width: 760px)`), no del viewport.
- La navegación pasa a ser una barra fija de una línea con desplazamiento horizontal y `mask-image: linear-gradient(90deg, #000 82%, transparent)`.

## Para shadcn/ui

Correspondencia con las variables del tema (`web/src/styles.css`). El modo oscuro sigue al sistema: no hay clase `.dark` ni selector.

```css
:root {
  --background: #ECF0E8;          /* paper */
  --card: #F8FAF6;                /* sheet */
  --popover: #F8FAF6;
  --foreground: #1C2541;          /* ink */
  --card-foreground: #1C2541;
  --primary: #1C2541;             /* botón principal en tinta */
  --primary-foreground: #F8FAF6;  /* on-ink */
  --muted-foreground: #5E6672;    /* graphite */
  --destructive: #B23A2A;         /* red-pencil */
  --accent: #E9DD62;              /* highlighter */
  --accent-foreground: #1C2541;
  --border: #D3DACD;              /* rule */
  --input: #D3DACD;
  --ring: #1C2541;
  --radius: 4px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --background: #141A29;
    --card: #1B2335;
    --popover: #1B2335;
    --foreground: #E4E9E0;
    --card-foreground: #E4E9E0;
    --primary: #E4E9E0;
    --primary-foreground: #141A29;
    --muted-foreground: #9AA3B2;
    --destructive: #F08A72;
    --accent: rgba(217, 204, 90, .38);
    --accent-foreground: #E4E9E0;
    --border: #2C3650;
    --input: #2C3650;
    --ring: #E4E9E0;
  }
}
```

`graphite` como color de texto provisional, `highlighter-soft` y los patrones de rayado no tienen equivalente en shadcn: van como variables propias (`--graphite`, `--highlighter-soft`) y utilidades.
