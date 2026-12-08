# Prototipo de la SPA

Fuentes del prototipo interactivo de todas las pantallas de la SPA. Es **referencia de diseño, no código de la app**: estilos en línea, datos de ejemplo y un formato propio (`.dc.html`) del lienzo donde se diseñó. En P2.1 se construyen los componentes reales en `web/` con los valores de `../tokens.md`.

- Dirección visual y decisiones de cada pantalla: `../visual-direction.md`.
- Lienzo publicado, con todas las pantallas una al lado de otra (privado; pide acceso a quien lo creó): https://claude.ai/artifact/WS3dKJa7VGfkctMxP3C5ZB

## Verlo en local

```
cd docs/design/prototype
python3 -m http.server 8000
```

Abre http://localhost:8000/viewer.html: es un índice con cada pantalla en claro y en oscuro. Los enlaces de la navegación saltan entre pantallas. Para ver la versión móvil, estrecha la ventana por debajo de 760 px.

`viewer.html` es un intérprete mínimo del formato `.dc.html`, hecho solo para revisar. Se le pueden pasar acciones para hacer capturas de un estado concreto, por ejemplo: `viewer.html?f=Main.dc.html&a=meta-enter|wait:900` confirma el día. Las acciones disponibles están comentadas en el propio fichero.

## Ficheros

| Fichero | Pantalla | Ruta en la app |
|---|---|---|
| `Main.dc.html` | Mi día | `/timesheet` |
| `Home.dc.html` | Inicio, con el bloque Tu semana | `/` |
| `Onboarding.dc.html` | Primeros pasos | `/onboarding` |
| `EmptyStates.dc.html` | Estados vacíos y avisos, statusline de Claude Code y comentario de la PR | varias |
| `Profitability.dc.html` | Rentabilidad | `/projects` |
| `WorkItem.dc.html` | Ficha de la issue | `/work-items/:id` |
| `Efficiency.dc.html` | Eficiencia | `/efficiency` |
| `Settings.dc.html` | Ajustes | `/settings` |
| `PeriodClose.dc.html` | Cierre de mes | `/period-close` |
| `Reports.dc.html` | Informe de cliente | `/reports` |
| `Catalog.dc.html` | Catálogo | `/catalog` |

Los ficheros `*Night.dc.html` y `Mobile*.dc.html` solo envuelven una pantalla en oscuro o a ancho de móvil para el lienzo. `canvas.json` es la disposición del lienzo. El visor local no los necesita.

## Si cambias el prototipo

Cambia aquí el `.dc.html`, revisa el resultado en el visor y, si la decisión cambia, actualiza `../visual-direction.md`. El lienzo publicado no se actualiza solo: hay que volver a publicarlo.
