# Tokens de diseño

Cómo se expresan en `web/src/styles.css` los valores de `DESIGN.md` (frontmatter). El porqué está en `visual-direction.md`. Si cambia un valor, cambia en los dos sitios.

## Color

Los tokens de Forge son variables propias (`--paper`, `--sheet`, `--ink`, `--on-ink`, `--graphite`, `--red-pencil`, `--highlighter`, `--highlighter-soft`, `--rule`, `--track`, `--pencil-ink`) y las de shadcn/ui apuntan a ellas. Cada uno lleva sus dos valores en `light-dark(claro, oscuro)` y decide `color-scheme`: el del sistema o, si la persona elige tema (D210), el de `data-theme` en `<html>`, que pone `public/theme.js` antes de pintar. No hay clase `.dark` ni se usa la variante `dark:` de Tailwind, que solo mira al sistema.

| Token | Variable shadcn |
|---|---|
| `paper` | `--background` |
| `sheet` | `--card`, `--popover`, `--muted` |
| `ink` | `--foreground`, `--card-foreground`, `--popover-foreground`, `--primary`, `--ring` |
| `on-ink` | `--primary-foreground` |
| `graphite` | `--muted-foreground` |
| `red-pencil` | `--destructive` |
| `highlighter` | `--accent` (con `--accent-foreground`: tinta en claro y en oscuro) |
| `rule` | `--border`, `--input` |

- `--hover-veil` es el velo de una fila o un control al pasar por encima: tinta al 4 % en claro y blanco al 4 % en oscuro. No es un color con significado.
- `report-paper` fija la paleta clara dentro del informe de cliente.

## Patrones

| Utilidad | Valor | Uso |
|---|---|---|
| `hatch-fine` | `repeating-linear-gradient(135deg, pencil-ink 0 1.3px, transparent 1.3px 3.2px)` + borde interior de 1 px | Barras y celdas de lo que sigue en curso o sin confirmar |
| `today` | Fondo `highlighter` con las esquinas desiguales | Hoy, en cualquier eje |
| `link` | Subrayado al 30 % del color del texto, entero al pasar; a 3 px | Enlaces dentro de un texto o una tabla |

## Tipografía

| Utilidad | Tamaño / interlínea | Peso |
|---|---|---|
| `type-headline` | 22 / 28, tracking −0,01em | 650 |
| `type-figure` | 22 / 28 | 650 |
| `type-title` | 17 / 24 | 650 |
| `type-body` | 15 / 22 | 400 |
| `type-caption` | 13 / 18 | 400 |
| `type-tick` | 12 / 16 | 400 |
| `type-brand` | 20 / 28, tracking −0,02em | 650 |

| Utilidad | Ejes de Recursive |
|---|---|
| `ink` | `CASL 0`, color `ink` |
| `pencil` | `CASL 1`, color `graphite` |
| `handwritten` | `CASL 1`, `CRSV 1`, `slnt −11`, color `graphite` |
| `mono` | `MONO 1` |

Formato: `Intl.NumberFormat('es-ES', { useGrouping: 'always' })`. Sin esa opción, los números de 4 cifras no llevan punto de millar.

## Forma, espacio y controles

| Qué | Valor |
|---|---|
| Radio | 6 px en hojas y paneles (`rounded-lg`), 4 px en controles (`rounded-md`), 2 px en barras y celdas (`rounded-sm`) |
| Sombras | Ninguna: `--shadow-*` a `0 0 #0000`. El borde de un control es `inset 0 0 0 1px rule`; los menús, las listas flotantes y los diálogos llevan 1 px en grafito al 60 % |
| Controles | 36 px de alto; 44 px con `pointer: coarse` |
| Página | 1360 px como mucho, 32 px a los lados (16 en móvil) y 20 px entre bloques; `scrollbar-gutter: stable` |
| Primeros pasos | 720 px como mucho y 32 px entre los pasos y el titular; lo demás, como la página |
| Barra de la página | 56 px, fija |
| Hoja | 24 px a los lados (16 en móvil): `INSET` en `components/page.tsx`; las filas y tablas lo llevan dentro |
| Barra lateral | 240 px; plegada, 56 px |
| Columna de al lado | 320 px desde 896 px de página |
| Fijo al desplazar | A 24 px de la barra |

## Movimiento

| Qué | Valor |
|---|---|
| Lápiz → tinta (`pen`) | `color .5s, font-variation-settings .5s, background-color .6s, box-shadow .6s`, con un retardo de 110 ms por fila al confirmar el día y de 6 ms por celda (máximo 1,2 s) al cerrar el mes |
| Plegar la barra | `width .2s` |
| Reducir movimiento | `prefers-reduced-motion: reduce`: sin transiciones |
