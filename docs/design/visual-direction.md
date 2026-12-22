# Dirección visual de la SPA: «Lápiz y tinta»

> Fuente de verdad del aspecto de `web/` y del porqué de cada pantalla. Los valores exactos están en `DESIGN.md` y `tokens.md`; la referencia visual, en `prototype/`. Se aplica en P2.1a (tokens de Tailwind/shadcn) y en cada pantalla.

## Decisiones de partida

| Eje | Decisión |
|---|---|
| Territorio | **Libro de obra**: Forge es el cuaderno de ingeniería del equipo, no un dashboard. Fechas al margen, el dibujo como protagonista y anotaciones junto a lo que comentan. |
| Relato | La app cuenta las tres preguntas de D88 (saber, entender, mejorar) a través de la **issue**, la unidad de trabajo. La navegación sigue ese relato (D95). |
| Marca | Identidad propia (sin la guía corporativa de Hiberus). |
| Elemento común | **El trazo de la issue**: cada issue dibujada sobre un calendario, con sus sesiones y sus hitos. Se repite en Tu trabajo, Issues, la ficha y Equipo. |
| Momento orquestado | Confirmar el día en Horas: las cifras pasan de provisionales a confirmadas. Es la única animación orquestada. |
| Densidad | Una sola anatomía para todas las pantallas (cabecera, filtros, hojas). Las personales llevan menos filas; las de gestión son densas como un libro mayor. |
| Modo de color | Claro y oscuro al mismo nivel; sigue al sistema. |

## Idea central

Lo que aún no está confirmado se ve **a lápiz** y lo confirmado se ve **en tinta**. Confirmar el día es pasar el lápiz a tinta; cerrar el mes, pasar a tinta todo el mes. La metáfora codifica la naturaleza de cada cifra (provisional, estimada, cerrada) sin llenar la pantalla de badges. Las notas que leen un dato también van a lápiz: son lo que se anota a mano en el margen de un cuaderno.

La metáfora es **solo visual**. Los textos de la interfaz nunca dicen «a lápiz», «en tinta» ni «entintar»: usan el vocabulario del dominio, **sin confirmar / confirmado** para el día (lo que hace la persona en Horas) y **provisional / definitivo** para las cifras del mes (abierto / cerrado). Por ejemplo: «Falta confirmar el 17», «Se quedan como están, sin horas en Redmine», «Cerrado y listo para enviar».

Cada pantalla **empieza por su conclusión**: el `h1` es el hallazgo, con cifras («Entregaste tres issues por 68,30 €.»), y la entradilla da el matiz. Las pruebas van debajo. El nombre de la pantalla ya está en la navegación; la línea de contexto encima del `h1` dice el periodo o la miga.

## Color

El papel es el de cálculo de ingeniería (verde grisáceo pálido). El modo oscuro es el **plano azul**: la misma hoja de noche.

| Token | Claro | Oscuro | Uso |
|---|---|---|---|
| `paper` | `#ECF0E8` | `#141A29` | Fondo |
| `sheet` | `#F8FAF6` | `#1B2335` | Hojas; capas por tono, sin sombras |
| `ink` | `#1C2541` | `#E4E9E0` | Texto y cifras confirmadas o cerradas |
| `graphite` | `#5E6672` | `#9AA3B2` | Lo provisional y lo secundario: sugerencias, notas, mes abierto |
| `red-pencil` | `#B23A2A` | `#F08A72` | Lo pendiente, lo erróneo y los umbrales de aviso (abajo) |
| `highlighter` | `#E9DD62` | `rgba(217,204,90,.38)` | «Hoy», selección, elemento activo |
| `rule` | `#D3DACD` | `#2C3650` | Pautas y bordes |

- Contraste validado: todo el texto ≥ 5:1 (AA) en ambos modos (mínimo: grafito sobre `paper` en claro, 5,03:1).
- Solo dos colores con significado: lápiz rojo y subrayador. Los gráficos se hacen con tintas (escala azul-tinta → grafito), nunca con un color por categoría (tampoco el rojo).
- **El rojo marca solo lo que pide acción o se sale de lo normal**, y siempre con un umbral fijo:
  - pendiente o error: días sin confirmar, consumos «sin tarea», modelos sin decidir, dispositivos sin conexión, herramientas en pausa (D104), campos inválidos;
  - sesiones con contexto alto (3 o más llamadas por encima del 70 %, D106) y el CI en rojo en el trazo;
  - una issue por encima de 2× lo normal de su tipo («3,2 veces lo normal») y, en la ficha, cada medida por encima del doble de lo normal;
  - en Proyectos, la IA por hora más de un 30 % sobre la media del área;
  - en Equipo, subidas ≥ 25 % frente al periodo anterior, reaperturas o CI en rojo ≥ 10 %, y en «Feature por persona» un coste mediano > 1,25× el del equipo o 5 o más sesiones con contexto alto.
- Las notas que leen un dato van en grafito, aunque hablen de algo marcado en rojo: si todo es alarma, nada lo es. Gastar no es un error: el gasto del mes nunca va en rojo.

## Tipografía

Una sola familia: **Recursive** (OFL, variable, autoalojada).

- **Linear** (`CASL 0`) para toda la UI; cifras tabulares, alineadas a la derecha, formato es-ES (`1.234,56 €`, `3 h 20`).
- **Casual** (`CASL 1`, trazo de mano) para lo que está «a lápiz»: horas y tareas sugeridas, importes provisionales, sugerencias por confirmar, y para las **notas al margen**.
- Los títulos (`h1`, títulos de sección y de hoja) van siempre en Linear y en tinta: su tipografía no cambia con el estado.
- Al confirmar, `font-variation-settings` y color transicionan de Casual + grafito a Linear + tinta.
- Escala: 14 / 16 / 20 / 28 / 40 px, sin tamaños intermedios, y dos pesos, 400 y 650. Interlínea base 24 px = **pauta del cuaderno**. La entradilla bajo el `h1` va a 20 px en grafito: no compite con el título. Excepciones: 12 px solo para números de día en tiras y ejes; el logotipo «forge» a 24 px; el informe de cliente (documento A4) con su propia escala de impresión.
- Prohibido: etiquetas en mayúsculas, monoespaciada para datos, «→» en botones, uniones con punto medio.

## Superficies y jerarquía

Sin superficies, todo queda en el mismo plano y la pantalla se lee como una masa: el ojo no sabe dónde empieza y acaba cada cosa. Por eso cada pantalla tiene tres planos y nada más:

1. **Papel** (`paper`): navegación, cabecera de la pantalla (contexto, `h1`, entradilla y la acción principal) y, si la pantalla tiene filtros, la barra de filtros. Los filtros de la pantalla van siempre ahí, nunca dentro de una hoja ni junto al título.
2. **Hojas** (`sheet`): cada objeto de datos principal va en su hoja, con un `h2` que dice qué contiene y su leyenda, una nota breve o los controles que solo le afectan a ella en la misma línea, antes del gráfico. Separadas 24 px; varias hojas sobre un mismo tema van bajo un título de sección. Nunca una hoja dentro de otra.
3. **Filas y grupos** dentro de la hoja: la cabecera de grupo es una fila de una sola celda con su subtotal y una regla en tinta; cada fila tiene la regla de lado a lado y una sola cifra principal. La última fila no lleva regla: el borde de la hoja ya cierra.

Todas las pantallas comparten el mismo ancho (1200 px), los mismos márgenes y las mismas separaciones. Ninguna, tampoco Horas, define su propia maqueta: las medidas viven en `prototype/forge.css` y el visor las comprueba (`a=audit`).

No es una cuadrícula de tarjetas: las hojas son pocas, grandes y distintas entre sí, sin sombra, separadas solo por tono. Entre bloques hay más aire que dentro de ellos. No hay cajas de aviso: lo pendiente se marca donde está (el día en el eje, la fila, el contador del menú).

## El trazo de la issue

El elemento que une el producto. Una rejilla de tres columnas, la misma en todas las pantallas que lo usan: **etiqueta | trazo | nota**.

```
            30 nov        lun 7         lun 14   17  hoy
Entregadas 68,30 €
Migrar autenticación a OIDC   ▮▮ █▮ █▮   ▮  ▮▮●      2 sesiones por encima del 70 %
portal-proveedores #142,        ░░░░░░░░             de contexto, hasta el 88 %. Ahí
Feature  31,40 €, 3,2 veces lo normal               se fue el 44 % del coste. Una
                                                     sesión nueva con un resumen
                                                     sale más barata.
```

- **Etiqueta**: título de la issue; debajo, repo, número y tipo; el coste como cifra principal y, si pasa de 2× lo normal de su tipo, «N veces lo normal» en rojo.
- **Trazo**, sobre un calendario común a todas las filas:
  - cada **sesión** es una barra más alta cuanto más costó; en tinta si la issue está entregada, en grafito si sigue en curso; en rojo si es una **sesión con contexto alto** (3 o más llamadas por encima del 70 %, D106);
  - bajo la línea base, los **hitos**: PR lista y revisiones (rayas), CI en rojo (cuadrado rojo) y merge (punto);
  - una **banda gris** con lo que dura una issue normal de su tipo (mediana; solo con referencia, invariante 11).
- **Nota al margen** (a lápiz, grafito, de dos a cinco líneas): la nota de la semana de esa issue (D91): el hecho con cifras y el consejo fijo de su regla (`architecture/11-insights.md` § 4, D106), con una línea discontinua hasta la marca que comenta cuando cabe. Solo si hay algo que decir.
- La leyenda va en la cabecera de la hoja, antes del dibujo: «sesión, alta si costó más», «contexto por encima del 70 %», «merge», «lo normal de su tipo».
- En el eje, «hoy» lleva el subrayador y un día pendiente de confirmar va en rojo.
- En la ficha, el trazo es grande (un día por columna, con los hitos rotulados) y cada sesión se puede seleccionar. En Equipo, los trazos típicos usan un eje relativo («día 1 … día 8»).
- En móvil, la nota pasa debajo del trazo y se ocultan las etiquetas que no caben.

## Navegación (D95)

```
forge
Tu trabajo
Issues
Equipo

Horas  1 día

Gestión
Proyectos
Cierre de mes
Catálogo  4
Salud  5

Ajustes  1
```

- Cuatro grupos por propósito: lo que se aprende (Tu trabajo, Issues, Equipo), la tarea diaria (Horas), la gestión del área y los ajustes. La etiqueta «Gestión» en grafito, sin mayúsculas. Sin rol de manager, Gestión solo tiene Proyectos (Salud incluida, D105).
- **Contadores en lápiz rojo**, sin fondo: días sin confirmar en Horas, cosas por decidir en Catálogo, lo que falla en Salud (recolectores en pausa, dispositivos sin conexión (D172), trabajos fallidos y barridos atrasados; D105), dispositivos sin conexión, herramientas en pausa o falta de clave en Ajustes. Son el aviso de lo pendiente: no hay banners ni notas bajo el menú.
- La pantalla activa lleva el subrayador en su etiqueta (no en el contador). Las de detalle marcan su sección: la ficha marca Issues y el informe de cliente marca Cierre de mes, como su miga.
- El informe de cliente no está en el menú: es lo que sale de cerrar un mes. Se abre desde «Meses cerrados» en Cierre de mes y desde cada cliente en Proyectos.
- No hay pantalla Personas (D84).

**En móvil** (contenedor de menos de 760 px, con *container queries* para que funcione igual en una ventana estrecha que en un panel):
- La navegación pasa a ser **una sola barra fija arriba**: «forge» y los enlaces en fila, con desplazamiento horizontal y el borde derecho difuminado para indicar que hay más. Se oculta la etiqueta «Gestión».
- En Horas, las pestañas de días pierden el nombre del día. Cada línea se apila: proyecto, tarea y, debajo, las horas con − / + y el coste.
- Las tablas se apilan (una celda por línea) o esconden sus columnas secundarias; solo la vista previa del informe A4 se desplaza en horizontal.

## Tu trabajo (`/`, todos)

La semana de la persona contada por sus issues (D36).

- **Cabecera**: «Semana del 14 al 18 de diciembre», el `h1` con lo que dice la semana («Entregaste tres issues por 68,30 €.») y la entradilla con el matiz («Dos costaron más del doble de lo normal para una Feature, y en las dos el contexto se llenó.»). Si hay un día sin confirmar, la acción principal es «Confirmar el jueves 17», con lo que queda sin enviar («7 h 30 y 12,70 € sin enviar a Redmine.»).
- **Hoja «Tus issues, del 30 de noviembre a hoy»**: grupos «Entregadas» (con su total) y «En curso» (con su total «hasta hoy»), cada issue con su trazo y su nota de la semana al margen. Cada fila abre la ficha.
- **Hoja «Tu gasto en diciembre, 175,94 €»** (D82): una columna por día (confirmado en tinta, sin confirmar rayado, futuro vacío), la previsión en la cabecera («A este ritmo, diciembre acabará en 284,21 €.») y el coste de cada suscripción en una línea.
- Un manager ve el Tu trabajo de cualquier persona desde Equipo (D92).

## Issues (`/work-items`, todos)

- Cabecera con el recuento del periodo («Llevas 9 issues en diciembre: 3 en curso y 6 entregadas.») y la entradilla con la issue más cara frente a lo normal, si la hay.
- Barra de filtros: Mías / Todo el equipo, tipo y proyecto.
- Una hoja con la misma fila y el mismo trazo que Tu trabajo, en grupos «En curso» y «Entregadas en diciembre»; de cada nota, solo el hecho.
- En «Todo el equipo», la persona de cada issue va en la línea de metadatos: el nombre para managers y «Tú» u «Otra persona» para el resto (D92).

## Ficha de la issue (`/work-items/:id`, todos)

- Miga: cliente › proyecto › tarea Redmine. `h1` con el título de la issue; la entradilla compara con su tipo («31,40 € en 7 días. Una Feature normal cuesta 9,80 € y tarda 4.») y sigue con el hecho de su nota de la semana. Debajo, repo y número, tipo, etiquetas, estado y «Ver en GitHub».
- **«Sesiones e hitos, del 9 al 16 de diciembre»**: el trazo grande, un día por columna, con la banda de lo normal, los hitos rotulados (PR lista, 1.ª revisión, CI en rojo, 2.ª revisión, merge) y la nota al margen. Al pulsar una sesión, se selecciona también en la tabla de abajo.
- **«Frente a una Feature normal»**: cuatro cifras grandes (coste de IA, de la rama al merge, rondas de revisión, horas en Redmine frente a las estimadas), cada una con lo normal debajo; en rojo solo lo que pasa del doble. Después, en dos grupos, **Cómo se trabajó** (contexto máximo, turnos, modelo y esfuerzo en una barra de tintas, caché, subagentes) y **Qué salió** (la PR con su tamaño, de lista a merge, reabierta), cada medida con su barra y una raya en lo normal, y una nota solo donde hay algo que decir.
- **«Sesiones»**: tabla por día (persona solo para managers, herramienta y llamadas, modelo y esfuerzo, turnos, contexto, coste), sincronizada con el trazo. El contexto de una sesión con contexto alto (3 o más llamadas ≥ 70 %, D106), en rojo.
- Comparar sirve para preguntarse por qué, no para juzgar. Sin referencia (menos de 10 issues entregadas del tipo) o sin tipo, la ficha lo dice y no compara (en Estados vacíos).

## Equipo (`/team`, todos; D91, D93)

Pensada para la retro mensual: tres patrones y un experimento.

- Contexto «De septiembre a noviembre, 82 issues entregadas». El `h1` es el hallazgo de mayor efecto del catálogo fijo (`architecture/11-insights.md` § 5.2, D106; p. ej. «Las sesiones con el contexto lleno cuestan 2,1 veces más.») y la entradilla, su segunda medida. Sin hallazgo con muestra suficiente, la vista 1.
- Barra de filtros: periodo (último mes, 3 meses, 6 meses; sin elegir, 3 meses), cliente, herramienta y, solo managers, persona. Van en la URL.
- **«Dos Feature típicas, día a día»**: una issue por grupo del hallazgo, la entregada más cerca de la mediana de coste de su grupo, uno al lado del otro sobre un eje relativo, con su resumen («9,80 €, 4 días y una ronda de revisión»).
- Los dos hallazgos siguientes del catálogo, cada uno en su hoja con su gráfico pequeño (p. ej. el coste de las Feature por mes, en columnas; esfuerzo alto o máximo frente a medio o bajo en los Bug, en barras) y la línea de su plantilla. Describen, no atribuyen causa.
- **«Cómo es una issue normal de cada tipo»**: el trazo típico de cada tipo con referencia (la entregada más cerca de la mediana de coste).
- **Las cifras**: las cinco vistas de `09-api-spa.md`, una hoja cada una, sin pestañas, para recorrerlas en la retro. Filas por tipo de issue con el número de entregadas debajo del nombre; cada vista acaba con una nota que la lee o define la métrica. Un tipo con menos de 10 entregadas sale en «Coste y ciclo» con lo que le falta y «sin referencia», y no ocupa fila en las demás.
- **Sin referencia en ningún tipo** (lo primero que ve el equipo): en lugar de vistas vacías, una hoja «Cuánto falta para comparar» con una fila por tipo, sus entregadas como marcas sobre 10 huecos, «sin referencia» y cuántas faltan. «Por herramienta» sale en cuanto una herramienta llega a 10.
- El reparto por modelo y esfuerzo es una barra apilada en la escala de tintas, sin colores de categoría: las tres partes de más coste (modelo con esfuerzo «alto o máximo», «medio o bajo» o «sin dato de esfuerzo») y «Otros», con la misma leyenda en todos los tipos.
- Una fila sin ninguna cifra lleva un solo «sin referencia», no uno por columna. En móvil, cada fila de las tablas se apila con el nombre de su columna junto a la cifra.
- **«Feature por persona»** (solo managers, D92): coste mediano, días, rondas, sesiones con contexto alto y coste en esfuerzo máximo; con menos de 10 issues, «sin referencia». Cada nombre abre su Tu trabajo.

## Horas (`/timesheet`, todos)

La revisión diaria (D62): el único sitio donde se confirma.

```
Horas, semana del 14 al 18 de diciembre
Jueves, 17 de diciembre
Sin confirmar.
 [lun 14 ✓] [mar 15 ✓] [mié 16 ✓] [jue 17 sin confirmar] [vie 18 sin confirmar]
┌────────────────────────────────────────────────────────────────────────────┐
│ 7 h 30 en 4 tareas                                            12,70 € en IA │
│ Forge            #4902 Diseño de la SPA            − 4 h 00 +      6,20 €  │  ← a lápiz
│ Interno          por la issue #56                                          │
│ Sin tarea  Asígnalos a una tarea o issue para poder confirmar el día.      │  ← lápiz rojo
│   ~/Descargas    opencode, 14 llamadas  [Asignar a una tarea o issue…] 0,85 € │
│ Te faltan 1 h 00 para tu jornada de 8 h 30.  [Confirmar y enviar a Redmine]│
└────────────────────────────────────────────────────────────────────────────┘
 Diciembre  12 días confirmados. Falta confirmar el 17.   ■■■□··········
```

- Pestañas horizontales con los días de la semana y su estado (✓ o «sin confirmar» en rojo), unidas a la hoja del día. Debajo, la hoja del mes con sus 31 días.
- Una línea por tarea de Redmine (proyecto y cliente, tarea y, debajo, de dónde viene: la issue, la rama o la revisión de una PR). Las horas sugeridas se ajustan con − / + de 15 min. La pauta (líneas de renglón) es visible aquí: es donde se escribe.
- Lo que no llegó por rama va a **«Sin tarea»**, agrupado solo dentro del día por repositorio y rama o por carpeta. Se asigna a una tarea de Redmine o a una issue de GitHub, con las usadas en los últimos días primero. No se recuerda nada para otros días (D85).
- El botón «Confirmar y enviar a Redmine» mantiene siempre su nombre: está desactivado mientras quede algo «sin tarea», y el motivo lo da la cabecera del grupo.
- **Confirmar** (`⌘↵`): las cifras pasan de lápiz a tinta fila a fila de izquierda a derecha (~500 ms, escalonado) y después el día se rellena en la tira del mes. Con `prefers-reduced-motion`, el cambio es instantáneo. El estado confirmado cambia también el texto («Reabrir día»).
- Aviso de jornada en grafito, sin alarma («Te faltan 1 h 00 para tu jornada de 8 h 30»). La jornada del día sale del calendario laboral (D84, D108): 8 h 30 de lunes a jueves y 7 h los viernes, salvo festivos y días de jornada reducida (7 h: julio y agosto, semana del Pilar…).
- Teclado: `j`/`k` moverse, `+`/`−` 15 min, `⌘↵` confirmar. Sin fila de leyenda en pantalla.

## Proyectos (`/projects`, todos; Gestión)

- Contexto «Proyectos del área, diciembre (abierto)». El `h1` es el hallazgo, calculado («Gemelo digital de planta usa un 56 % más de IA por hora que la media.»); la entradilla da el total del área.
- Barra de filtros: periodo (mes, mes anterior, últimos 3 meses) y Coste / Tarifa API.
- **«Proyectos por cliente, de más a menos IA por hora»**: grupos por cliente con su total y, solo para managers, el enlace a su último informe (D198); cada proyecto con su gasto y horas, su IA por hora (gasto en IA ÷ horas de Redmine) como cifra principal, el gasto diario del periodo sobre el mismo eje que Tu trabajo («hoy» marcado, el futuro en blanco) y una nota al margen solo si cumple una de sus dos reglas: variación de la IA por hora ≥ 25 % frente al periodo anterior o una tarea con ≥ 50 % del gasto (`architecture/11-insights.md` § 6). Al pie, «Sin imputar» si hay gasto sin tarea (D199), la fila total del área y la definición de la métrica en una línea. En 3 meses, una barra por semana.
- No es un gráfico que haya que aprender a leer (se descartó un nomograma): una lista ordenada con su definición.
- Mes abierto: cifras y barras en grafito y a lápiz; periodo cerrado: tinta. En rojo, solo la IA por hora más de un 30 % sobre la media.
- Al pulsar un proyecto, su hoja de detalle: una frase con cifras y una lectura, **Por tarea de Redmine**, **Issues con más gasto** con el reparto por herramienta (sin nombres, D59; cada una abre su ficha) y, solo para managers, **Por persona** (D10).

## Cierre de mes (`/period-close`, manager; Gestión)

El momento en que **todo el mes pasa de lápiz a tinta**.

- Contexto «Cierre de diciembre, sábado 2 de enero». El `h1` dice qué falta para cerrar («Diciembre se puede cerrar en cuanto decidas un modelo.») y la entradilla, quién tiene días sin confirmar.
- **«Cerrar diciembre»** es la acción principal, en la cabecera: desactivada mientras haya bloqueos, con el motivo debajo («Primero, el modelo de abajo.»).
- **Modelos sin decidir** («1 modelo sin decidir»): la misma fila de decisión que en Catálogo, con «Impide cerrar diciembre.» en rojo en la cabecera de la hoja. Los usos sin valorar, igual.
- **«Días confirmados por persona»**: una fila por persona con la tira de los 31 días (tinta si está confirmado, rayado si tiene uso sin confirmar, raya baja si es laborable sin uso, en blanco los fines de semana y festivos), «19 de 19 días» y, al margen, «Faltan el 22 y el 23» en rojo o el aviso de un dispositivo sin conexión o de una herramienta en pausa en grafito («opencode en pausa desde el 28: llegará como ajuste», D104), con enlace a Salud para el detalle (D105). El manager no confirma por nadie.
- **Los días sin confirmar no bloquean** (D50), y no hay casilla de «acepto»: si quedan días sin confirmar, **«Cerrar diciembre» primero enseña cómo quedará el mes** («Antes de cerrar, verás cómo queda.»). El `h1` pasa a «Así quedará diciembre si lo cierras ahora.», la entradilla dice de quién son y qué les pasa («Los tres días de Pablo y Javier se quedan como están, sin horas en Redmine.»), las filas afectadas se subrayan con su nota al margen en tinta («Se cierra sin el 22 y el 23.») y sus días pasan ya a cuadro hueco. En la cabecera quedan «Cerrar así» (cierra) y «Esperar» (vuelve atrás sin cambiar nada). La consecuencia se ve en los datos y no en un texto legal. Sin días pendientes, «Cerrar diciembre» cierra directamente. Al cerrar, esos días quedan como cuadro hueco en tinta, distintos de los confirmados.
- **«Diciembre, de momento 2.743,90 € en tres suscripciones»**: unidades y coste de cada suscripción en euros y en dólares (cada uso al cambio del BCE de su día) y, como una fila más, los ajustes de meses anteriores que se publican con este cierre (D55) y, si los hay, los usos sin precio («38 usos sin precio, a 0 €», D103).
- **«Meses cerrados»**: cada mes con su versión, quién lo cerró y, si se reabrió, el motivo; y el enlace a sus informes de cliente.
- Al cerrar, las tiras pasan a tinta persona a persona y aparece la hoja «Informes de diciembre», lista para preparar cada informe. **Reabrir** pide un motivo y solo vale para el último mes cerrado.

## Informe de cliente (`/reports`, manager)

- Se abre desde Cierre de mes o desde Proyectos; la miga lo dice («Cierre de mes › Informe de cliente»). El `h1` nombra el informe («Informe de Ferroluz, noviembre.») y la entradilla, su estado («Cerrado y listo para enviar, sin nombres de personas.»).
- La pantalla es **una vista previa del documento tal y como se imprime**: una hoja de papel (ancho A4). Acciones en la cabecera: «Descargar PDF», que abre el diálogo de impresión del navegador con estilos que dejan solo la hoja (D69), y «Excel». Barra de filtros: cliente, mes y nivel de detalle (Proyectos, Tareas, o Tareas, PR y modelos; D49).
- **La hoja siempre va en claro**, también con la app en oscuro: es papel.
- **El documento**: arriba, el emisor y la fecha; luego el cliente en grande, el mes y una frase con el total (coste de IA, horas, IA por hora, número de proyectos y la cifra a tarifa API); una tabla por proyecto con su total; después, por proyecto, sus tareas de Redmine, con las PR y los modelos debajo según el nivel; al pie, «Cómo leer este informe» (con la nota de los usos sin precio si los hay, D103) y la fecha de cierre.
- **Sin nombres de personas** (D10, D59).
- **Mes abierto = borrador**: «Borrador para Ferroluz, diciembre.», el documento a lápiz con «Borrador: las cifras pueden cambiar hasta el cierre.» y la acción «Imprimir borrador».

## Catálogo (`/catalog`, manager; Gestión)

- Contexto «Catálogo, viernes 18 de diciembre». El `h1` cuenta lo que espera una decisión («Cuatro cosas esperan a que decidas para imputar bien diciembre.»).
- **«Por decidir»**, primero, agrupado como cualquier tabla: «Proyectos de Redmine sin cliente» (con su importe) y «Modelos que Forge no reconoce» (cabecera de grupo en rojo, «Impiden cerrar diciembre.»). Todas las filas tienen la misma forma, en una línea y en la rejilla de tres columnas:
  - qué es (nombre; debajo, «Redmine #412, 3 miembros» o la herramienta);
  - la respuesta: un `select` y «Asignar» (secundario: la acción principal de la pantalla no está aquí). Los clientes, en el de proyectos; los modelos conocidos y «Sin precio», en el de modelos;
  - el efecto al margen, a lápiz («41 usos sin valorar.»).
- La **sugerencia** viene preseleccionada y a lápiz («Parece GPT-5.3 Codex (OpenAI)»): asignarla es un clic. Sin sugerencia, el `select` dice «Ninguno se parece. Elige…» y «Asignar» está desactivado hasta elegir.
- Al asignar, la fila pasa a tinta en su sitio, subrayada un momento: la respuesta en lugar del `select` y la consecuencia al margen («Ya se puede imputar en Horas.», «Se valora a su precio.», «Sus usos quedan sin coste.»).
- **«El catálogo»**, como título de sección, con la hora de la última sincronización con Redmine y «Sincronizar» a la derecha, y tres pestañas unidas a su hoja:
  - **Clientes** (D86): son de Forge, Redmine no interviene. Tabla con proyectos y uso del mes, «Renombrar» en línea y «Archivar» solo si no tiene proyectos. El interno lleva la nota «interno» y no se archiva; los archivados van al final en grafito con «Recuperar». Alta por nombre al pie (nombre duplicado: error en línea).
  - **Proyectos**: agrupados por cliente, tipo libro mayor (tareas abiertas, personas, uso del mes), con «Cambiar cliente» y «Archivar» (confirmación en línea con su consecuencia). Al pie, plegados, «Otros proyectos de Redmine» (sin horas recientes o descartados, D148) con buscador: dar de alta, descartar o recuperar.
  - **Suscripciones**: unidad, precio y su origen (el precio por crédito se cambia como versión nueva desde una fecha, D81; «Cambiar un precio revalora los meses abiertos, no los cerrados.»). Sin canales: son un seed (D96); los usos descartados se ven en Ajustes › Dispositivos.
- Sin pestaña de repositorios: las ramas de integración se detectan solas (D75) y no hay reglas por repo; el destino siempre sale de la tarea (D85).

## Salud (`/health`, manager; Gestión; D105)

¿Estamos perdiendo datos? Es la vista de equipo de Ajustes › Dispositivos y usa la misma fila: qué es (con quién debajo), su estado y una nota al margen.

- `h1` con lo más urgente y la entradilla con el plazo: «Forge no lee Claude Code 2.2 en el portátil de Javier.» / «Hay 28 días para arreglarlo antes de que Claude Code borre esos datos.». Sin problemas: «Todo llega.».
- **«3 versiones por revisar»** («2 en pausa» en rojo a la derecha): en pausa en rojo, con el plazo al margen («Se pierde en 28 días.» en rojo, «opencode no borra nada.» en grafito); «Sin probar» en grafito. Debajo, una línea con las versiones al día.
- **Relecturas**: «Pedir relectura» en la cabecera de la hoja abre el formulario en una línea (herramienta, versión, desde, Forge mínimo, qué se arregla). Cada petición: «5 de 6» y quién falta al margen, con «Forge antiguo» si su CLI no la ejecuta (D170). Copilot en VS Code no se puede elegir.
- **«4 dispositivos con problemas»**: sin conexión (dos días laborables sin heartbeat, rojo; no sale si otro dispositivo de la persona se conecta, D172), Forge antiguo, VS Code sin configurar, usos descartados (estados de `architecture/11-insights.md` § 7). Un dispositivo conectado sin uso no es un problema.
- **«2 issues con una tarea de Redmine que no vale»**: solo si las hay; la issue abre su ficha.
- **Servidor**: valoración e imputación con su última pasada y lo pendiente («50 usos pendientes», «Faltan 2 modelos en Catálogo.» como enlace) y los trabajos fallidos en rojo («Redmine no responde (503)»), cada job periódico con su última pasada (atrasado en rojo, D171), el último webhook de GitHub y, desde noviembre, el calendario laboral del año siguiente que falte.
- Sin gráficas ni «Reintentar».

## Ajustes (`/settings`, todos)

- El `h1` abre con lo que no funciona, si lo hay («Tu portátil Windows no se conecta desde el martes 15.», «Forge no puede enviar tus horas a Redmine.»), y la entradilla dice qué pasa con los datos («Lo que uses en él llegará cuando vuelva.»). Sin problemas: «Todo al día.».
- Tres pestañas, como en Catálogo: **Cuenta**, **Dispositivos** y **Privacidad**. Un número en lápiz rojo en la pestaña avisa de algo por resolver. Abre en la pestaña del problema.
- **Cuenta**:
  - Redmine: con qué usuario estás conectado, la clave enmascarada y el último envío; «Cambiar clave», con validación en línea, o «Quitar». Sin clave, los días se confirman igual y las horas quedan pendientes.
  - «Tu ficha»: jornada y calendario laboral del año (festivos y días de jornada reducida, D84, D108) y acceso (de Keycloak), solo lectura.
- **Dispositivos** («Tus dispositivos», con «Añadir un dispositivo», que muestra el comando de instalación):
  - Una fila por dispositivo con su estado; se despliega para ver sus herramientas, qué lee de cada una y su estado, y cuántos usos se descartaron por ser de canales que no paga Hiberus.
  - El dispositivo sin conexión (dos días laborables sin heartbeat; en grafito con «Tu {otro} sí envía.» si otro suyo se conecta, D172) sale en rojo y desplegado, con la última señal y qué hacer («Si está encendido, ejecuta `forge doctor` en una terminal de Windows.»). Si otro dispositivo de la persona sí envía, se dice como un hecho («Tu Ubuntu en WSL sí envía.»), sin deducir qué falla (D106). Con heartbeat y sin uso: «Sin uso desde el …», en grafito, sin contar como problema.
  - Cada herramienta lleva su versión y su estado: «Leyendo» en grafito; «Versión no probada» en grafito, sin rojo (se lee con normalidad); **«En pausa desde el 14»** en rojo, que pone el dispositivo en rojo y suma al contador. Debajo, qué pasa con los datos y qué hacer (D104): «Forge aún no entiende opencode 2.5. Lo que uses se queda guardado en opencode y se enviará solo cuando actualices Forge. Ya está avisado quien mantiene Forge.» Si la persona puede ayudar, la línea siguiente propone `forge debug schema --tool opencode` («solo guarda nombres de campos, ningún dato»). Un dispositivo con una herramienta en pausa sigue enviando el resto: su estado dice «opencode en pausa», no «sin conexión».
  - «Quitar dispositivo» pide confirmar en línea y dice qué consecuencias tiene.
- **Privacidad** (D59):
  - «Qué recoge Forge»: lo que recoge y lo que nunca lee ni envía.
  - «Un uso de IA, tal cual sale de tu dispositivo»: cada campo en una línea con su valor en monoespaciada y, al lado, una nota a lápiz que explica para qué sirve. «Ver el JSON» muestra el evento completo. Cierra con «No hay ningún campo para el texto de la conversación».
  - «Quién ve qué» (tú, todo el área, managers, quien vea la PR) y la advertencia del equipo pequeño (D79).

## Primeros pasos (`/onboarding`)

- **Ruta propia**, sin las pantallas de la app en la navegación: la instalación no vive en Tu trabajo. Se abre en el primer acceso de una persona sin dispositivos conectados; «Terminar más tarde» lleva a Tu trabajo, que recuerda cuántos pasos faltan.
- La columna de navegación lista los pasos (hechos en tinta con ✓, el actual subrayado, los futuros a lápiz y bloqueados) y la página del paso usa la misma anatomía que el resto: contexto «Primeros pasos, paso N de 4», `h1`, una hoja y la acción en su pie.
- Pasos (secuencia real, por eso numerados):
  1. **Antes de empezar**: qué recoge, qué no lee nunca y quién ve qué. La confianza se gana antes de instalar.
  2. **Instala Forge**: comando por SO con Copiar; la página avanza sola al llegar el primer heartbeat y lista las herramientas detectadas. «Continuar» bloqueado mientras se espera.
  3. **Conecta Redmine**: aparece hecho si la clave se dio en `forge setup`; se puede posponer (Horas la pedirá al enviar horas).
  4. **Tu mes**: la recuperación llena la tira día a día, rayada; al acabar, «Revisar el primer día» (Horas) o «Ir a Tu trabajo».
- La SPA **refleja** lo que hace el CLI; no lo repite. Cada paso se completa desde donde se haga.
- Comandos y código en Recursive con el eje `MONO`: misma familia, sin monoespaciada ajena.

## Estados vacíos y avisos

- Patrón: dentro de la hoja que estaría llena, una frase de 20 px con lo que ha pasado, una línea en grafito con el siguiente paso y, si hay arreglo, el control **en el mismo sitio** (p. ej. la clave de Redmine se pega en Horas, no en Ajustes).
- Errores sin disculpas ni vaguedad: qué falla y qué pasa con los datos («El servidor no responde. Tus dispositivos guardan el uso y lo enviarán cuando vuelva.»).
- Casos del prototipo: Tu trabajo con los primeros pasos sin terminar; Horas sin nada pendiente, en un día sin uso y sin clave de Redmine; Ajustes con un dispositivo que dejó de enviar y otro con una herramienta en pausa; Tu trabajo el primer día del mes; Catálogo vacío (la acción es importar de Redmine); error al cargar; Proyectos sin uso; Tu trabajo en una semana sin nada que anotar («Nada que anotar al margen.»); la ficha sin referencia de su tipo y sin tipo.

## Statusline y comentario de la PR

- **Statusline**: el segmento de Forge al final de la del usuario: `◆ #4821 hoy 11,30 €`, `◇ sin tarea`, `◇ ayer sin confirmar` y, desde el 70 % de contexto, `▲ contexto 78 %` en lápiz rojo (D33, D91). Con una herramienta del equipo en pausa, `◇ Forge no lee opencode 2.5` en lápiz rojo (D104); el toast de opencode dice lo mismo.
- **Comentario de la PR**: el total, el desglose por herramienta, la tarea Redmine y, con referencia, lo normal de su tipo con «Ver en Forge», que abre la ficha. Sin nombres (D37, D59).

## Reglas de detalle

- Números en es-ES con `useGrouping: 'always'`: por defecto `Intl` no agrupa los de 4 cifras («1877,15 €»). Espacio de no separación entre cifra y unidad («2 €», «88 %»).
- En oscuro, el control activo con subrayador translúcido lleva texto en `ink` (claro), no oscuro.
- El rayado a lápiz es para «una parte sin confirmar dentro de algo en tinta», no para todo un periodo abierto.
- Barras que se comparan entre sí comparten escala.
- La selección de un día en una tira se marca en la etiqueta con el subrayador, no con un fondo detrás de la barra.
- Tablas como rejilla (`display:grid` con `role="table"`), con columnas fijas para números y `nowrap` en importes y carpetas. Así no se rompen «portal-proveedores» ni «684,20 €».
- Formularios en línea: campos con `min-width:0`. Las etiquetas de un `select` se mantienen cortas.
- Un pie de acción (nota y botón) no debe partirse: la nota es flexible y el botón `flex:none`.
- Un botón desactivado mantiene su nombre; el motivo va en una línea junto a él o en la cabecera de lo que falta.
- Un estado confirmado cambia también el texto, no solo el color: «6 h 30 enviadas a Redmine en 3 proyectos».
- Si no hay sugerencia, no se ofrece «Confirmar». Se dice que no hay parecido y la acción principal pasa a ser la otra.
- Una barra sin etiquetas no explica nada: los días confirmados llevan día y ✓.
- **Menos texto**: cada frase se gana su sitio. Sin subtítulos que repiten el título, sin notas de relleno ni pies que explican lo evidente.

## Resto de la app

- **Formas**: radio 4 px en controles y hojas; sin sombras, sin degradados, sin cuadrícula de tarjetas idénticas.
- **Movimiento**: solo como respuesta a una acción (abrir, asignar, confirmar), salvo el paso a tinta al confirmar el día y al cerrar el mes.
- **Texto**: voz activa, tono de cuaderno, el mismo verbo en botón y confirmación («Confirmar día» → «Día confirmado»).

## Lo que evitamos a propósito

- Crema + serif + terracota (cliché del «cuaderno»): papel de ingeniería, Recursive, tinta azul-negra.
- Líneas finas por todas partes (estilo periódico): la pauta solo donde tiene función.
- Negro + un acento ácido en oscuro: plano azul con tintas claras.
- La plantilla genérica de panel: titular, párrafo gris, caja de aviso con borde rojo, columna de «insights» y tarjetas al pie.

## Prototipo

- Fuentes en el repo: `docs/design/prototype/`, con un visor local y una comprobación automática de la anatomía (ver su `README.md`). Son la referencia de cada pantalla, sus estados y sus textos.
- Valores exactos para implementar: `docs/design/tokens.md` y `DESIGN.md`.
- Lienzo publicado con todas las pantallas en claro, oscuro y móvil: https://claude.ai/artifact/WS3dKJa7VGfkctMxP3C5ZB (no se actualiza solo: hay que volver a publicarlo tras cambiar el prototipo).
