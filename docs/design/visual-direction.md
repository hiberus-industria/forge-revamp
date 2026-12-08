# Dirección visual de la SPA: «Lápiz y tinta»

> Fuente de verdad del aspecto de `web/`. Decidida el 2026-12-06. Se aplica en P2.1 (tokens de Tailwind/shadcn) y en cada pantalla.

## Decisiones de partida

| Eje | Decisión |
|---|---|
| Territorio | **Cuaderno de trabajo**: Forge es el cuaderno del equipo, no un dashboard. |
| Marca | Identidad propia (sin la guía corporativa de Hiberus). |
| Elemento memorable | El ritual de **«Mi día»**. El resto de la app, en silencio. |
| Densidad | Mixta por perfil: aireada en lo personal (Inicio, Mi día, Ajustes), densa tipo libro mayor en lo de manager (Rentabilidad, Cierre, Catálogo). |
| Modo de color | Claro y oscuro al mismo nivel; sigue al sistema. |
| Cierre del día | Progreso acumulado: el mes se va «entintando» día a día. |

## Idea central

Lo que aún no está confirmado se ve **a lápiz** y lo confirmado se ve **en tinta**. Confirmar el día es pasar el lápiz a tinta. La metáfora codifica la naturaleza de cada cifra (provisional, estimado, cerrado) sin llenar la pantalla de badges.

La metáfora es **solo visual**. Los textos de la interfaz nunca dicen «a lápiz», «en tinta» ni «entintar»: usan el vocabulario del dominio, **sin confirmar / confirmado** para el día (lo que hace la persona en «Mi día») y **provisional / definitivo** para las cifras del mes (abierto / cerrado). Por ejemplo: «Falta confirmar el jueves 17», «Cerrar con 3 días sin confirmar», «Periodo cerrado: cifras definitivas».

## Color

El papel es el de cálculo de ingeniería (verde grisáceo pálido). El modo oscuro es el **plano azul**: la misma hoja de noche.

| Token | Claro | Oscuro | Uso |
|---|---|---|---|
| `paper` | `#ECF0E8` | `#141A29` | Fondo |
| `sheet` | `#F8FAF6` | `#1B2335` | Superficies; capas por tono, sin sombras |
| `ink` | `#1C2541` | `#E4E9E0` | Texto y cifras confirmadas o cerradas |
| `graphite` | `#5E6672` | `#9AA3B2` | Lo provisional: sugerencias, mes abierto |
| `red-pencil` | `#B23A2A` | `#F08A72` | Solo lo pendiente o erróneo |
| `highlighter` | `#E9DD62` | `#D9CC5A` (texto oscuro encima; en superficies, al 16 %) | «Hoy», selección, elemento activo |
| `rule` | `#D3DACD` | `#2C3650` | Pautas y bordes |

- Contraste validado: todo el texto ≥ 5:1 (AA) en ambos modos.
- Solo dos colores con significado: lápiz rojo y subrayador. Los gráficos se hacen con tintas (escala azul-tinta → grafito), no con un arcoíris de categorías.

## Tipografía

Una sola familia: **Recursive** (OFL, variable, autoalojada).

- **Linear** (`CASL 0`) para toda la UI; cifras tabulares, alineadas a la derecha, formato es-ES (`1.234,56 €`, `3 h 20`).
- **Casual** (`CASL 1`, trazo de mano) solo para lo que está «a lápiz»: horas y tareas sugeridas, importes provisionales.
- Al confirmar, `font-variation-settings` y color transicionan de Casual + grafito a Linear + tinta.
- Escala: 14 / 16 / 20 / 28 / 40 px, sin tamaños intermedios, y dos pesos, 400 y 650. Interlínea base 24 px = **pauta del cuaderno**. La entradilla bajo el `h1` va a 20 px en grafito: no compite con el título.
- Prohibido: etiquetas en mayúsculas, monoespaciada para datos, «→» en botones, uniones con punto medio.

## Superficies y jerarquía

Sin superficies, todo queda en el mismo plano y la pantalla se lee como una masa: el ojo no sabe dónde empieza y acaba cada cosa. Por eso cada pantalla tiene tres planos y nada más:

1. **Papel** (`paper`): navegación, cabecera de la pantalla (contexto, `h1`, entradilla y la acción principal) y, si la pantalla tiene filtros, la barra de filtros. Los filtros de la pantalla van siempre ahí, nunca dentro de una hoja ni junto al título.
2. **Hojas** (`sheet`): cada objeto de datos principal va en su hoja, con un `h2` que dice qué contiene y su leyenda, una nota breve o los controles que solo le afectan a ella en la misma línea, antes del gráfico. Separadas 24 px; varias hojas sobre un mismo tema van bajo un título de sección. Nunca una hoja dentro de otra.
3. **Filas y grupos** dentro de la hoja: la cabecera de grupo es una fila de una sola celda con su subtotal y una regla en tinta; cada fila tiene la regla de lado a lado y una sola cifra principal. La última fila no lleva regla: el borde de la hoja ya cierra.

Todas las pantallas comparten el mismo ancho (1200 px), los mismos márgenes y las mismas separaciones. Ninguna, tampoco Horas, define su propia maqueta: las medidas viven en `prototype/forge.css` y el visor las comprueba (`a=audit`).

No es una cuadrícula de tarjetas: las hojas son pocas, grandes y distintas entre sí, sin sombra, separadas solo por tono. Entre bloques hay más aire que dentro de ellos.

El rojo marca solo lo que pide acción o está mal (pendiente, error, contexto desde el 70 % y los umbrales de cada pantalla). Las notas que leen un dato van en grafito: si todo es alarma, nada lo es.

## «Mi día», el momento memorable

```
 ┌──┬────────────────────────────────────────────────────┐
 │L │  Viernes, 4 de diciembre                    6 h 30 │
 │M │ ─────────────────────────────────────────────────── │  ← pauta visible solo aquí
 │X │  Proyecto X   #4821 Migrar a OIDC      3 h 20 12,40 € │  ← a lápiz
 │J │  Proyecto Y   #4790 Revisión QA        1 h 10  4,05 € │
 │▌V│  Sin tarea     2 grupos              asignar  1,20 € │  ← lápiz rojo
 │  │                        Confirmar día y enviar horas │
 └──┴────────────────────────────────────────────────────┘
 Diciembre  ■■□□··················   ← el mes se entinta
```

- Pestañas horizontales para los días de la semana sobre la hoja del día, con el estado de cada día debajo del número; la activa se une a la hoja. Debajo, la hoja del mes.
- La pauta (líneas de renglón) solo es visible aquí: es donde se escribe.
- **Confirmar** (`⌘↵`): las cifras se entintan fila a fila de izquierda a derecha (~500 ms, escalonado) y después el día se rellena en la tira del mes. Es la **única animación orquestada** de la app; con `prefers-reduced-motion` el cambio es instantáneo.
- Una línea por tarea de Redmine; debajo, en grafito, de dónde viene (rama o issues). Lo que no llegó por rama va a **«Sin tarea»**, agrupado solo dentro del día por repositorio y rama o por carpeta. Se asigna a una tarea de Redmine o a una issue de GitHub, con las usadas en los últimos días primero. No se recuerda nada para otros días (D85).
- No se puede confirmar con consumos «sin tarea»; el botón dice cuántos faltan.
- Aviso de jornada en grafito, sin alarma («Te faltan 1 h 30 para tu jornada de 8 h 30»). La jornada es fija (D84): 8 h 30 de lunes a jueves, 7 h los viernes.
- Teclado: `j`/`k` moverse, `+`/`−` 15 min, `⌘↵` confirmar; leyenda visible al pie.

## Inicio

- **El mes es lo principal**: la tira de «Mi día» crece hasta ser un gráfico de gasto diario (columna por día; tinta = confirmado, rayado a lápiz = sin confirmar; laborables futuros como línea punteada; fines de semana y festivos vacíos). Al pulsar un día, su detalle debajo.
- **Cabecera**: `h1` con el mes, una frase de resumen («228,77 € en IA en 13 días de trabajo. Falta confirmar el jueves 17.») y una sola acción principal (confirmar el día pendiente más antiguo), con los días que faltan para el cierre. Sin saludo ni KPIs sueltos.
- **Tu gasto del mes** (D82): una barra por suscripción (Copilot, Claude Enterprise, LiteLLM) en una **escala común de euros**, con el gasto en tinta y la previsión rayada hasta fin de mes. Copilot añade sus créditos en grafito como dato secundario. Sin rojo: gastar no es un error.
- **Tu gasto por proyecto**: selector Coste / Catálogo. En Coste la parte rayada viene de días sin confirmar; en Catálogo las barras son solo contorno (referencia) y se da la comparación con el coste.
- **Proyectos del área** (solo `forge-manager`): tabla densa tipo libro mayor (gasto IA, horas Redmine, IA por hora, frente al mes anterior), a lápiz mientras el mes está abierto; subidas > 25 % en lápiz rojo.
- Por defecto adoptados, revisables: previsión lineal por días laborables (sin vacaciones); Proyectos del área dentro de Inicio para managers.

## Primeros pasos (onboarding)

- **Ruta propia `/onboarding`**, sin las pantallas de la app en la navegación: la instalación no vive en Inicio. Se abre en el primer acceso de una persona sin equipos conectados; «Terminar más tarde» lleva a Inicio, que solo recuerda cuántos pasos faltan.
- Disposición: la columna de navegación lista los pasos (pasos hechos en tinta con ✓, el actual subrayado, los futuros a lápiz y bloqueados) y la página del paso usa la misma anatomía que el resto: cabecera con «paso N de 4», una hoja y la acción en su pie.
- Pasos (secuencia real, por eso numerados):
  1. **Antes de empezar**: qué recoge, qué no lee nunca y quién ve qué. La confianza se gana antes de instalar.
  2. **Instala Forge**: comando por SO con Copiar; la página avanza sola al llegar el primer heartbeat y lista las herramientas detectadas. «Continuar» bloqueado mientras se espera.
  3. **Conecta Redmine**: aparece hecho si la clave se dio en `forge setup`; se puede posponer («Mi día» la pedirá al enviar horas).
  4. **Tu mes**: la recuperación llena la tira día a día, rayada a lápiz; al acabar, «Revisar el primer día» (Mi día) o «Ir a Inicio».
- La SPA **refleja** lo que hace el CLI; no lo repite. Cada paso se completa desde donde se haga.
- Comandos y código en Recursive con el eje `MONO`: misma familia, sin monoespaciada ajena.

## Estados vacíos y avisos

- Patrón: una frase de 20 px con lo que ha pasado, una línea en grafito con el siguiente paso y, si hay arreglo, el control **en el mismo sitio** (p. ej. la clave de Redmine se pega en «Mi día», no en Ajustes).
- Errores sin disculpas ni vaguedad: qué falla y qué pasa con los datos («Tus equipos siguen guardando el uso y lo enviarán cuando vuelva»).
- Equipo sin envíos: en lápiz rojo con la fecha del último envío y `forge doctor` como remedio.
- Catálogo vacío (manager): la acción es importar de Redmine; se avisa de que el uso no se pierde mientras tanto.
- Inicio con primeros pasos sin terminar: cuántos faltan, qué implica cada uno y «Seguir con los primeros pasos».

## Navegación de manager

Grupo «Gestión» (sin mayúsculas ni etiqueta decorativa) bajo las pantallas de todos (Inicio, Mi día, Rentabilidad y Eficiencia): Cierre de mes, Informes, Catálogo. Ajustes al final. No hay pantalla Personas (D84).

**En móvil** (contenedor de menos de 760 px, con *container queries* para que funcione igual en una ventana estrecha que en un panel):
- La navegación pasa a ser **una sola barra fija arriba**: «forge» y los enlaces en fila, con desplazamiento horizontal y el borde derecho difuminado para indicar que hay más.
- Se ocultan la etiqueta «Gestión» y la nota de equipos. El contenido empieza en la primera pantalla.
- En Horas, las pestañas de días pierden el nombre del día. Cada línea se apila: proyecto, tarea y, debajo, las horas con − / + y el coste.
- Las tablas se apilan (una celda por línea) o esconden sus columnas secundarias; solo la vista previa del informe A4 se desplaza en horizontal.

## Catálogo

- Arriba, la hoja «Por decidir» (proyectos sin cliente y modelos sin identificar). Debajo, el título de sección «El catálogo» con «Sincronizar» a la derecha y las pestañas **Clientes**, **Proyectos**, **Suscripciones**, con el número de pendientes en lápiz rojo. En Suscripciones van también los canales (herramienta + proveedor → suscripción, D58) y el precio por crédito de cada suscripción, que se cambia como versión nueva desde una fecha (D81). Acción secundaria: «Sincronizar con Redmine» con la hora de la última sincronización.
- **Lápiz y tinta también aquí**: lo que llega de Redmine sin completar entra a lápiz en la hoja «Por decidir», con el cliente en línea y la nota en lápiz rojo si bloquea el cierre; al «Dar de alta» pasa a tinta en su cliente, subrayado un momento. El cliente se elige entre los de Forge; si falta, un enlace lleva a Clientes.
- **Clientes** (D86): son de Forge, Redmine no interviene. Alta por nombre al pie de la tabla (nombre duplicado: error en línea), tabla con proyectos y uso del mes, «Renombrar» en línea y «Archivar» solo si no tiene proyectos. El interno lleva la nota «interno» y no se archiva; los archivados van al final en grafito con «Recuperar».
- Proyectos agrupados por cliente, tabla tipo libro mayor (tareas abiertas, personas, uso del mes).
- Sin pestaña de repositorios: las ramas de integración se detectan solas (D75) y no hay reglas por repo, el destino siempre sale de la tarea (D85).
- Modelos por identificar: sugerencia a lápiz; «Confirmar» o «No tiene precio de catálogo» la pasan a tinta.

## Rentabilidad

- **Lista de proyectos ordenada** por IA por hora de trabajo (gasto en IA ÷ horas de Redmine), no un gráfico que haya que interpretar (un nomograma de rectas de €/h constante no se entiende).
- Cada fila responde a tres preguntas: cuánto (gasto y horas), cuánto por hora frente a la media (barra con una raya vertical = media del área) y hacia dónde va (6 meses en minicolumnas con **escala común**, y la variación frente al mes anterior).
- Fila total del área al pie. Debajo, la definición de la métrica en una línea y que «no es buena ni mala por sí misma».
- Solo se marca en lápiz rojo lo que supera la media en más de un 30 %. Mes abierto: cifras y barras en grafito (sin rayado: con todo abierto, rayar solo añade ruido); periodo cerrado: tinta.
- El `lead` es el hallazgo, calculado. Controles: periodo (mes, mes anterior, últimos 3 meses), cliente y Coste/Catálogo.
- Al pulsar una fila, su detalle debajo: frase con cifras y una lectura, tabla por tarea de Redmine, pull requests con más gasto con reparto por herramienta (sin nombres, D59; cada una abre la ficha de su issue) y, solo para managers, reparto por persona (D10).

## Tu semana (bloque de Inicio, D91)

- Va justo debajo del gráfico del mes, antes de los gastos: es la parte de aprender, no de contar. En pantalla se llama «Tu semana», como «Tu gasto del mes»; en los documentos, Mi semana.
- Registro personal y aireado: hasta tres observaciones, una por bloque, sin líneas ni tarjetas. Cada una tiene una frase con el hecho y la cifra (20 px), una línea en grafito con el detalle y una sugerencia concreta, y un enlace a la ficha de la issue o a «Mi día».
- Ordenadas por el coste al que afectan. Sin rojo: no son errores, son cosas para probar. Sin observaciones: «Nada destacable esta semana» (en Estados vacíos).

## Ficha de la issue (`/work-items/:id`)

- Registro denso de manager. Ruta de miga (cliente › proyecto › tarea Redmine), `h1` con el título de la issue y una línea con número, tipo, etiquetas, estado y enlace a GitHub.
- El `lead` es la lectura de la issue, calculada: cuánto costó frente a su tipo y dónde se fue el coste.
- **Frente a las issues del mismo tipo**: tabla con esta issue, la mediana y una barra con la mediana como raya vertical (el mismo recurso que Rentabilidad). Solo se marca en rojo lo que pasa del doble de la mediana. Debajo, que comparar sirve para preguntarse por qué, no para juzgar.
- Dos columnas: **Cómo se trabajó** (turnos, llamadas, contexto máximo, compactaciones, subagentes, caché y el reparto del coste por modelo y esfuerzo en una barra de tintas) y **Qué salió** (tamaño de la PR, rondas, CI en rojo, tiempo en revisión, reaperturas y las tres horas: confirmadas en Forge, registradas y estimadas en Redmine).
- **Cronología** por días: los hitos de GitHub en negrita (rama, PR lista, revisiones, CI en rojo, merge) entre las sesiones, cada una con herramienta, modelo y esfuerzo, turnos, contexto máximo (rojo desde el 70 %) y coste. La columna Persona solo para managers.
- Sin referencia (menos de 10 issues del tipo) o sin tipo: la ficha lo dice en una frase y no compara (en Estados vacíos).

## Eficiencia (`/efficiency`, todos)

- El `lead` es el hallazgo del periodo; debajo, una línea para la retro mensual (tres patrones y un experimento, D93). Filtros, en la barra de filtros: periodo, cliente, herramienta y, solo managers, persona.
- Las cinco vistas, bajo el título de sección «Las cifras» y una debajo de otra en hojas, para recorrerlas en la retro sin pestañas: coste y ciclo, resultado de los cambios, salud de las sesiones, modelo y esfuerzo, y herramientas IA. Filas por tipo de issue con el número de entregadas debajo del nombre.
- Un tipo con menos de 10 entregadas muestra «sin referencia» en grafito y casual en lugar de medianas (invariante 11).
- El reparto por modelo y esfuerzo es una barra apilada en la escala de tintas, sin colores de categoría.
- Cada vista acaba con una nota que la lee o explica la métrica. Rojo solo en lo que destaca (subidas ≥ 25 %, reaperturas ≥ 10 %).
- **Por persona** (solo managers, D92): tabla de las Feature con coste mediano, días, rondas, sesiones con contexto alto y coste en esfuerzo máximo; cada nombre abre su semana. La nota recuerda que las personas ven el equipo sin nombres.

## Statusline y comentario de la PR

- Statusline: el segmento de Forge al final de la del usuario. El aviso `▲ contexto 78 %` va en lápiz rojo desde el 70 %.
- Comentario de la PR: total, desglose por herramienta, modelos, sesiones, tarea y, con referencia, la línea de la mediana de su tipo con enlace a la ficha. Sin nombres.

## Informe de cliente (`/reports`, manager)

- La pantalla es **una vista previa del documento tal y como se imprime**: una hoja de papel (ancho A4) con controles encima. Se eligen el cliente, el mes y el nivel de detalle: Proyectos, Tareas, o Tareas, PR y modelos (D49).
- Dos acciones: «Imprimir o guardar en PDF», que usa el diálogo del navegador con estilos de impresión que dejan solo la hoja (D69), y «Descargar Excel».
- **La hoja siempre va en claro**, también con la app en oscuro: es papel.
- **El documento**:
  - Arriba, el emisor y la fecha. Luego el cliente en grande, el mes y una frase con el total: coste de IA, horas, IA por hora, número de proyectos y la cifra a precio de catálogo.
  - Una tabla por proyecto con su total. Después, por proyecto, sus tareas de Redmine; las PR van debajo de cada tarea y los modelos, en una línea.
  - Al pie, «Cómo leer este informe» (coste frente a catálogo, horas de Redmine y qué cuenta como coste de una PR) y la fecha de cierre.
- **Sin nombres de personas** (D10, D59).
- **Mes abierto = borrador**: el documento va a lápiz, con un recuadro «Borrador. Diciembre sigue abierto…», y el botón dice «Imprimir borrador».

## Cierre de mes (`/period-close`, manager)

- Es el momento en que **todo el mes pasa de lápiz a tinta**. El título va en tinta como en todas las pantallas; mientras el mes está abierto, el lápiz se ve en las cifras y la entradilla dice en una frase qué falta para cerrar.
- **Días confirmados por persona**:
  - Una fila por persona con la tira de los 31 días: tinta si está confirmado, rayado a lápiz si tiene uso sin confirmar, raya baja si es laborable sin uso, y en blanco los fines de semana y festivos.
  - A la derecha, «19 de 19» o «Faltan el 22 y el 23» en rojo.
  - El manager no confirma por nadie; Forge les recuerda los días pendientes en Inicio y en la statusline.
- **Valoración**: modelos sin decidir, que se resuelven en línea igual que en Catálogo; usos sin precio; y aviso de equipos sin conexión desde antes de fin de mes. Este aviso no impide cerrar: lo que llegue tarde va a ajustes (D55).
- **Total por suscripción**: unidades y coste de los usos en dólares y en euros (cada uso al cambio del BCE de su día). Debajo, los **Ajustes de meses anteriores** que se publican con este cierre.
- **Una acción principal**:
  - «Cerrar diciembre». Un modelo sin decidir la bloquea.
  - Con días sin confirmar se puede cerrar, pero hay que marcar que se entiende qué pasa con ellos. El botón dice «Cerrar con 3 días sin confirmar».
  - Al cerrar, las tiras se entintan de golpe, persona a persona, y las cifras de suscripciones pasan a tinta. Los días cerrados sin confirmar quedan como cuadro hueco en tinta, distintos de los confirmados.
- **Reabrir** pide un motivo, solo vale para el último mes cerrado y queda en el **Historial** con la versión de las cifras.

## Ajustes (`/settings`, todos)

- Tres pestañas, como en Catálogo: **Cuenta**, **Equipos** y **Privacidad**. Un número a lápiz rojo en la pestaña avisa de algo por resolver: un equipo sin envíos o la falta de clave de Redmine.
- **Cuenta**:
  - Redmine muestra con qué usuario estás conectado, la clave enmascarada y el último envío. Puedes cambiar la clave, con validación en línea, o quitarla. Si la quitas, se explica qué pasa: los días se confirman igual y las horas quedan pendientes.
  - «Tu ficha»: jornada (fija, D84) y acceso (de Keycloak), solo lectura.
- **Equipos**:
  - Una fila por equipo que se despliega para ver sus herramientas, qué lee de cada una y su estado.
  - El equipo sin envíos sale en rojo y desplegado, con el arreglo («ejecuta `forge doctor`») y la tranquilidad de que no se pierde nada.
  - Se dice cuántos usos se descartaron en el equipo por ser de canales que no paga Hiberus.
  - Quitar un equipo pide confirmar en línea y dice qué consecuencias tiene. «Añadir un equipo» muestra el comando de instalación.
- **Privacidad**:
  - Es la parte más cuidada de la pantalla: un uso de IA **tal cual sale del equipo**. Cada campo va en una línea con su valor en monoespaciada y, al lado, una nota a lápiz que explica para qué sirve. Al pulsar una línea, se resalta y su nota pasa a tinta.
  - «Ver el JSON» muestra el evento completo.
  - Cierra con «No hay ningún campo para el texto de la conversación», una tabla de «Quién ve qué» y la advertencia del equipo pequeño (D79).

## Reglas de detalle

- Números en es-ES con `useGrouping: 'always'`: por defecto `Intl` no agrupa los de 4 cifras («1877,15 €»).
- En oscuro, el control activo con subrayador translúcido lleva texto en `ink` (claro), no oscuro.
- El rayado a lápiz es para «una parte sin confirmar dentro de algo en tinta», no para todo un periodo abierto.
- Barras que se comparan entre sí comparten escala: en «Tu gasto del mes», todas las suscripciones se miden en la misma escala de euros.
- La selección de un día en una tira se marca en la etiqueta con el subrayador, no con un fondo detrás de la barra.
- Tablas como rejilla (`display:grid` con `role="table"`), con columnas fijas para números y `nowrap` en importes y carpetas. Así no se rompen «portal-proveedores» ni «684,20 €».
- Formularios en línea: campos con `min-width:0`. Las etiquetas de un `select` se mantienen cortas («Puerto de Bilbao (nuevo)»).
- Un pie de acción (nota y botón) no debe partirse: la nota es flexible y el botón `flex:none`.
- Un estado confirmado cambia también el texto, no solo el color: «6 h 30 enviadas a Redmine en 3 proyectos».
- Si no hay sugerencia, no se ofrece «Confirmar». Se dice que no hay parecido y la acción principal pasa a ser la otra.
- Una barra sin etiquetas no explica nada: los 5 días confirmados llevan día y ✓.
- La navegación es la misma en todas las pantallas de manager. Las cuatro secciones de gestión van bajo «Gestión», en el mismo orden en todas, y Ajustes queda aparte.

## Resto de la app

- **Personal**: aireado, una idea por bloque, la pauta de 24 px sin líneas visibles. La tira del mes aparece también en Inicio.
- **Manager**: denso tipo libro mayor; filas a la pauta, cifras alineadas, lápiz/tinta indica provisional/cerrado. Las tablas van en hojas; dentro, jerarquía tipográfica en vez de tarjetas.
- **Formas**: radio 4 px en controles y hojas; sin sombras, sin degradados, sin cuadrícula de tarjetas idénticas.
- **Movimiento**: solo como respuesta a una acción (abrir, asignar, confirmar), salvo el entintado.
- **Texto**: voz activa, tono de cuaderno, el mismo verbo en botón y confirmación («Confirmar día» → «Día confirmado»).

## Lo que evitamos a propósito

- Crema + serif + terracota (cliché del «cuaderno»): papel de ingeniería, Recursive, tinta azul-negra.
- Líneas finas por todas partes (estilo periódico): la pauta solo donde tiene función.
- Negro + un acento ácido en oscuro: plano azul con tintas claras.

## Prototipo

- Fuentes en el repo: `docs/design/prototype/`, con un visor local (ver su `README.md`). Son la referencia de cada pantalla, sus estados y sus textos.
- Valores exactos para implementar: `docs/design/tokens.md`.
- Lienzo publicado con todas las pantallas en claro, oscuro y móvil: https://claude.ai/artifact/WS3dKJa7VGfkctMxP3C5ZB
