# Tokens de diseño

Valores exactos que usa el prototipo (`docs/design/prototype/`), listos para pasarlos al tema de `web/` en P2.1. El porqué de cada uno está en `visual-direction.md`; aquí solo están los valores.

## Color

| Token | Claro | Oscuro | Uso |
|---|---|---|---|
| `paper` | `#ECF0E8` | `#141A29` | Fondo de la app |
| `sheet` | `#F8FAF6` | `#1B2335` | Superficies (hojas). Capas por tono, sin sombras |
| `ink` | `#1C2541` | `#E4E9E0` | Texto, cifras confirmadas o cerradas, botón principal |
| `on-ink` | `#F8FAF6` | `#141A29` | Texto sobre `ink` (botón principal) |
| `graphite` | `#5E6672` | `#9AA3B2` | Lo provisional y lo secundario: notas, cabeceras de tabla, mes abierto |
| `red-pencil` | `#B23A2A` | `#F08A72` | Solo pendiente o error. Nunca para «mucho» o «por encima de la media» |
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
| Rayado a lápiz | `repeating-linear-gradient(135deg, graphite 0 1.2px, transparent 1.2px 5px)` con borde interior de 1 px en `graphite` | Parte sin confirmar dentro de algo en tinta (días, barras, meses abiertos en Planes) |
| Subrayador de texto | `linear-gradient(transparent 58%, highlighter 58%, highlighter 92%, transparent 92%)` | Elemento activo de la navegación |
| Pestaña activa | `box-shadow: inset 0 -3px 0 highlighter` | Pestañas de sección |
| Cerrado sin confirmar | Cuadro hueco: `box-shadow: inset 0 0 0 1.5px ink` | Días que se cerraron a lápiz (Cierre de mes) |

## Tipografía

Una sola familia: **Recursive** (variable, OFL), autoalojada en la app. En el prototipo se carga de Google Fonts con los ejes `slnt, wght, CASL, CRSV, MONO`.

| Uso | Ajuste |
|---|---|
| UI, cifras confirmadas | `font-variation-settings: 'CASL' 0` |
| Lo que va a lápiz (sugerido, provisional) | `font-variation-settings: 'CASL' 1` + color `graphite` |
| Código, rutas, comandos, nombres de modelo | `font-variation-settings: 'MONO' 1` |
| Todas las cifras | `font-variant-numeric: tabular-nums`, alineadas a la derecha, formato es-ES |

Escala usada en el prototipo:

| Tamaño / interlínea | Peso | Uso |
|---|---|---|
| 40 / 48 | 650, tracking −0,015em | Título de pantalla |
| 36 / 44 | 650 | Cliente en el informe |
| 28 | 650 | Cifras grandes («6 h 30») |
| 20 / 28 | 400 | Entradilla con la conclusión de la pantalla |
| 18 / 24–26 | 650 / 400 | Título de hoja / entradilla secundaria |
| 16 / 24 | 400 | Texto base (24 px = pauta del cuaderno) |
| 15 / 20 | 400–600 | Filas de tablas densas, botones |
| 14 / 20 | 400 | Notas, cabeceras de tabla, leyendas |
| 13 / 18–20 | 400 | Pies de pantalla, notas del informe, ejes |

La escala de `visual-direction.md` es 14 / 16 / 20 / 28 / 40. El prototipo añade 13, 15, 18 y 36 en tablas densas, entradillas e informe. En P2.1, decidir si se consolidan.

Formato: `Intl.NumberFormat('es-ES', { useGrouping: 'always' })`. Sin esta opción, los números de 4 cifras no llevan punto de millar. Euros `1.234,56 €`, dólares `1.234,56 $`, horas `3 h 20`, porcentajes `64 %`.

## Forma y espacio

| Token | Valor |
|---|---|
| Radio | 4 px en controles y hojas; 2 px en barras, celdas y filas resaltadas |
| Sombras | Ninguna. Los bordes de controles son `inset 0 0 0 1px rule` |
| Altura de control | 44 px (40 px en compactos, 36 px en filtros) |
| Padding de hoja | `20px clamp(16px, 2.5vw, 28px) 24px` |
| Ancho máximo del contenido | 1040–1120 px; navegación de 200–240 px |
| Medida de texto | 600–680 px en entradillas |
| Separación entre filas | Borde inferior de 1 px `rule`; discontinuo para filas secundarias (PR, herramientas) |

## Movimiento

| Qué | Valor |
|---|---|
| Lápiz → tinta | `transition: color .5s ease, font-variation-settings .5s ease, background-color .6s ease` |
| Entintado escalonado («Mi día», Cierre) | `transition-delay` de 6–12 ms por celda |
| Reducir movimiento | `@media (prefers-reduced-motion: reduce)`: sin transiciones |

## Móvil

- Corte a **760 px de ancho del contenedor** (`container-type: inline-size` en la raíz y `@container (max-width: 760px)`), no del viewport.
- La navegación pasa a ser una barra fija de una línea con desplazamiento horizontal y `mask-image: linear-gradient(90deg, #000 82%, transparent)`.

## Para shadcn/ui (P2.1)

Correspondencia propuesta con las variables del tema:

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
.dark {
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
```

`graphite` como color de texto provisional, `highlighter-soft` y los patrones de rayado no tienen equivalente en shadcn: van como variables propias (`--graphite`, `--highlighter-soft`) y utilidades.
