# Prototipo de la SPA

Fuentes del prototipo interactivo de todas las pantallas de la SPA. Es **referencia de diseño, no código de la app**: datos de ejemplo y un formato propio (`.dc.html`) del lienzo donde se diseñó. Los estilos comunes están en `forge.css`; cada pantalla solo añade lo suyo (sus gráficos). En P2.1a se construyen los componentes reales en `web/` con los valores de `../tokens.md`.

- Dirección visual y decisiones de cada pantalla: `../visual-direction.md`.
- Lienzo publicado, con todas las pantallas una al lado de otra (privado; pide acceso a quien lo creó): https://claude.ai/artifact/WS3dKJa7VGfkctMxP3C5ZB

## Verlo en local

```
cd docs/design/prototype
python3 -m http.server 8000
```

Abre http://localhost:8000/viewer.html: es un índice con cada pantalla en claro y en oscuro, en el orden del menú. Algunas aceptan propiedades por URL, p. ej. `&props={"manager":false}` (vista sin rol de manager) o `&props={"tab":"privacy"}` en Ajustes o `&props={"ok":true}` en Salud (todo en orden). Los enlaces de la navegación saltan entre pantallas. Para ver la versión móvil, estrecha la ventana por debajo de 760 px.

`viewer.html` es un intérprete mínimo del formato `.dc.html`, hecho solo para revisar. Se le pueden pasar acciones para hacer capturas de un estado concreto, por ejemplo: `viewer.html?f=Main.dc.html&a=meta-enter|wait:900` confirma el día. Las acciones disponibles están comentadas en el propio fichero.

## Estilos comunes y comprobación

- `forge.css` es la única fuente de los estilos compartidos: tokens claros y oscuros, navegación, página, cabecera (`.ph`), barra de filtros (`.toolbar`), hojas (`.sheet`, `.sheet-head`, `.sheet-foot`), títulos de sección, tablas (`.table`, `.tr`, grupos, totales), botones, chips, pestañas, campos, estado vacío y el corte de móvil.
- El formato `.dc.html` no puede enlazar una hoja de estilos externa, así que `sync-css.py` copia `forge.css` en el `<helmet>` de cada pantalla (dentro de `<style data-forge>`) y regenera la navegación (D95) con la pantalla actual marcada; las de detalle marcan su sección (la ficha, Issues; el informe, Cierre de mes). Ejecútalo tras cualquier cambio en `forge.css` o en la navegación: `python3 sync-css.py`. Con `--check` falla si alguna pantalla está desincronizada. No toca los envoltorios (`*Night`, `Mobile*`).
- `viewer.html?f=<Pantalla>.dc.html&a=audit` comprueba la anatomía común y escribe los fallos en `<pre id="audit">`: tamaños y pesos de letra fuera de la escala, ancho y márgenes de página, cabecera, hojas (relleno, separación, título, regla bajo la última fila), filtros fuera de la barra y alturas de botón. Ignora la navegación, los gráficos (`[data-chart]`), las maquetas (`[data-mock]`) y el documento A4 (`[data-doc]`). Una pantalla no está terminada si no pasa a 1440 px y a 390 px.

## Ficheros

| Fichero | Pantalla | Ruta en la app |
|---|---|---|
| `Home.dc.html` | Tu trabajo | `/` |
| `Issues.dc.html` | Issues | `/work-items` |
| `Main.dc.html` | Horas | `/timesheet` |
| `Onboarding.dc.html` | Primeros pasos | `/onboarding` |
| `EmptyStates.dc.html` | Estados vacíos y avisos, statusline de Claude Code y comentario de la PR | varias |
| `Profitability.dc.html` | Proyectos | `/projects` |
| `WorkItem.dc.html` | Ficha de la issue | `/work-items/:id` |
| `Efficiency.dc.html` | Equipo | `/team` |
| `Settings.dc.html` | Ajustes | `/settings` |
| `PeriodClose.dc.html` | Cierre de mes | `/period-close` |
| `Reports.dc.html` | Informe de cliente | `/reports` |
| `Catalog.dc.html` | Catálogo | `/catalog` |
| `Health.dc.html` | Salud (manager, D105) | `/health` |

Los ficheros `*Night.dc.html` y `Mobile*.dc.html` solo envuelven una pantalla en oscuro o a ancho de móvil para el lienzo. `canvas.json` es la disposición del lienzo. El visor local no los necesita.

## Si cambias el prototipo

Lo común se cambia en `forge.css` (y después `python3 sync-css.py`); lo propio de una pantalla, en su `.dc.html`. Pasa la comprobación (`a=audit`) a 1440 y 390 px, revisa el resultado en claro, en oscuro y en móvil y, si la decisión cambia, actualiza `../visual-direction.md`, `../tokens.md` y `/DESIGN.md`. El lienzo publicado no se actualiza solo: hay que volver a publicarlo.
