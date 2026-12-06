# Dirección visual de la SPA: «Lápiz y tinta»

> Fuente de verdad del aspecto de `web/`. Decidida el 2026-12-06. Se aplica en P2.1 (tokens de Tailwind/shadcn) y en cada pantalla.

## Decisiones de partida

| Eje | Decisión |
|---|---|
| Territorio | **Cuaderno de trabajo**: Forge es el cuaderno del equipo, no un dashboard. |
| Marca | Identidad propia (sin la guía corporativa de Hiberus). |
| Elemento memorable | El ritual de **«Mi día»**. El resto de la app, en silencio. |
| Densidad | Mixta por perfil: aireada en lo personal (Inicio, Mi día, Ajustes), densa tipo libro mayor en lo de manager (Rentabilidad, Cierre, Planes). |
| Modo de color | Claro y oscuro al mismo nivel; sigue al sistema. |
| Cierre del día | Progreso acumulado: el mes se va «entintando» día a día. |

## Idea central

Lo que aún no está confirmado se ve **a lápiz** y lo confirmado se ve **en tinta**. Confirmar el día es pasar el lápiz a tinta. La metáfora codifica la naturaleza de cada cifra (provisional, estimado, cerrado) sin llenar la pantalla de badges.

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
- Escala: 14 / 16 / 20 / 28 / 40 px. Interlínea base 24 px = **pauta del cuaderno**.
- Prohibido: etiquetas en mayúsculas, monoespaciada para datos, «→» en botones, uniones con punto medio.

## «Mi día», el momento memorable

```
 ┌──┬────────────────────────────────────────────────────┐
 │L │  Viernes, 4 de diciembre                    6 h 30 │
 │M │ ─────────────────────────────────────────────────── │  ← pauta visible solo aquí
 │X │  Proyecto X   #4821 Migrar a OIDC      3 h 20 12,40 € │  ← a lápiz
 │J │  Proyecto Y   #4790 Revisión QA        1 h 10  4,05 € │
 │▌V│  Sin proyecto  2 grupos              asignar  1,20 € │  ← lápiz rojo
 │  │                        Confirmar día y enviar horas │
 └──┴────────────────────────────────────────────────────┘
 Diciembre  ■■□□··················   ← el mes se entinta
```

- Pestañas de índice a la izquierda para los días de la semana; el activo se une a la hoja.
- La pauta (líneas de renglón) solo es visible aquí: es donde se escribe.
- **Confirmar** (`⌘↵`): las cifras se entintan fila a fila de izquierda a derecha (~500 ms, escalonado) y después el día se rellena en la tira del mes. Es la **única animación orquestada** de la app; con `prefers-reduced-motion` el cambio es instantáneo.
- No se puede confirmar con consumos «sin proyecto»; el botón dice cuántos faltan.
- Aviso de jornada en grafito, sin alarma («Te faltan 1 h 30 para tu jornada de 8 h»).
- Teclado: `j`/`k` moverse, `+`/`−` 15 min, `⌘↵` confirmar; leyenda visible al pie.

## Inicio

- **El mes es lo principal**: la tira de «Mi día» crece hasta ser un gráfico de gasto diario (columna por día; tinta = confirmado, rayado a lápiz = sin confirmar; laborables futuros como línea punteada; fines de semana y festivos vacíos). Al pulsar un día, su detalle debajo.
- **Cabecera**: `h1` con el mes, una frase de resumen («228,77 € en IA en 13 días de trabajo. El jueves 17 sigue a lápiz.») y una sola acción principal (confirmar el día pendiente más antiguo), con los días que faltan para el cierre. Sin saludo ni KPIs sueltos.
- **Tus planes**: usado en tinta y previsión rayada hasta fin de mes; marca en lápiz rojo donde acaba lo incluido y aviso de cuándo se pasará y cuánto extra supone. Copilot en créditos (extra en €), el resto en €.
- **Tu gasto por proyecto**: selector Coste / Catálogo. En Coste la parte rayada viene de días sin confirmar; en Catálogo las barras son solo contorno (referencia) y se da la comparación con el coste.
- **Proyectos del área** (solo `forge-manager`): tabla densa tipo libro mayor (gasto IA, horas Redmine, IA por hora, frente al mes anterior), a lápiz mientras el mes está abierto; subidas > 25 % en lápiz rojo; al pie, asientos sin consumir imputados a Licencias.
- Por defecto adoptados, revisables: previsión lineal por días laborables (sin vacaciones); Proyectos del área dentro de Inicio para managers.

## Primeros pasos (onboarding)

- **Ruta propia `/onboarding`**, sin la navegación de la app: la instalación no vive en Inicio. Se abre en el primer acceso de una persona sin equipos conectados; «Terminar más tarde» lleva a Inicio, que solo recuerda cuántos pasos faltan.
- Disposición: índice de pasos a la izquierda (como el índice de un cuaderno; pasos hechos en tinta con ✓, el actual subrayado, los futuros a lápiz y bloqueados) y la página del paso a la derecha, con una sola acción.
- Pasos (secuencia real, por eso numerados):
  1. **Antes de empezar**: qué recoge, qué no lee nunca y quién ve qué. La confianza se gana antes de instalar.
  2. **Instala Forge**: comando por SO con Copiar; la página avanza sola al llegar el primer heartbeat y lista las herramientas detectadas. «Continuar» bloqueado mientras se espera.
  3. **Conecta Redmine**: aparece hecho si la clave se dio en `forge setup`; se puede posponer («Mi día» la pedirá al enviar horas).
  4. **Tus carpetas**: las que creó el asistente, con su ruta; explica cuándo usarlas (sin repositorio) y cuándo no (repositorio → rama).
  5. **Tu mes**: la recuperación llena la tira día a día, rayada a lápiz; al acabar, «Revisar el primer día» (Mi día) o «Ir a Inicio».
- La SPA **refleja** lo que hace el CLI; no lo repite. Cada paso se completa desde donde se haga.
- Comandos y código en Recursive con el eje `MONO`: misma familia, sin monoespaciada ajena.

## Estados vacíos y avisos

- Patrón: una frase de 20 px con lo que ha pasado, una línea en grafito con el siguiente paso y, si hay arreglo, el control **en el mismo sitio** (p. ej. la clave de Redmine se pega en «Mi día», no en Ajustes).
- Errores sin disculpas ni vaguedad: qué falla y qué pasa con los datos («Tus equipos siguen guardando el uso y lo enviarán cuando vuelva»).
- Equipo sin envíos: en lápiz rojo con la fecha del último envío y `forge doctor` como remedio.
- Catálogo vacío (manager): la acción es importar de Redmine; se avisa de que el uso no se pierde mientras tanto.
- Inicio con primeros pasos sin terminar: cuántos faltan, qué implica cada uno y «Seguir con los primeros pasos».

## Navegación de manager

Grupo «Gestión» (sin mayúsculas ni etiqueta decorativa) bajo las pantallas personales: Cierre de mes, Informes, Planes, Catálogo, Personas. Ajustes al final. «Dimensionar» cuelga de Planes y solo aparece dentro de esa sección.

**En móvil** (contenedor de menos de 760 px, con *container queries* para que funcione igual en una ventana estrecha que en un panel):
- La navegación pasa a ser **una sola barra fija arriba**: «forge» y los enlaces en fila, con desplazamiento horizontal y el borde derecho difuminado para indicar que hay más.
- Desaparecen la etiqueta «Gestión» y la nota de equipos. El contenido empieza en la primera pantalla.
- En «Mi día», los días de la semana pasan a ser pestañas en horizontal sobre la hoja. Cada línea se apila: proyecto, tarea y, debajo, las horas con − / + y el coste.
- Las tablas anchas (cierre, rentabilidad, personas) se desplazan en horizontal dentro de su hoja.

## Catálogo

- Pestañas con el número de pendientes en lápiz rojo: **Proyectos**, **Productos y reparto**, **Repositorios**, **Modelos**. Acción secundaria: «Sincronizar con Redmine» con la hora de la última sincronización.
- **Lápiz y tinta también aquí**: lo que llega de Redmine sin completar entra a lápiz en un bloque «por completar» (borde en lápiz rojo) con cliente y carpeta en línea; al «Dar de alta» pasa a tinta en su cliente, subrayado un momento.
- Carpeta validada en vivo (minúsculas, números y guiones; única por cliente) y con la ruta resultante `~/forge/projects/<cliente>/<proyecto>` como confirmación. Cliente nuevo que propone Redmine: se crea al elegirlo.
- Proyectos agrupados por cliente, tabla tipo libro mayor (carpeta, tarea por defecto, personas, uso del mes). «Licencias» visible pero marcada como de sistema.
- Clave de reparto de producto: barra apilada en tintas, porcentajes editables, suma validada a 100 %, y **siempre como versión nueva desde un mes** (no se reescribe el pasado).
- Reglas de repositorio: las personales repetidas se proponen para «Hacer global».
- Modelos por identificar: sugerencia a lápiz; «Confirmar» o «No tiene precio de catálogo» la pasan a tinta.

## Planes

- La imagen es una **rejilla persona × mes** (mes cerrado → futuro) por suscripción: cada asignación es una barra continua con el nombre de la plantilla al inicio. Meses cerrados en tinta y bloqueados; mes abierto y futuros a lápiz (rayado). Asignación por meses completos, visible en la forma.
- Pulsar un mes editable abre un editor en línea «desde ese mes» que explica el efecto antes de aplicar (asiento, cuota, revaloración del mes abierto, el mes anterior se paga entero en una baja).
- Junto a cada persona, uso medio de 3 meses frente a lo incluido; > 90 % en lápiz rojo («paga extra», «al límite»), < 30 % «poco uso». Las sugerencias viven en Dimensionar planes.
- Plantillas en tabla; cambiar un precio crea una versión desde un mes; una cuota distinta es otra plantilla, no una excepción (D77).

## Rentabilidad

- **Lista de proyectos ordenada** por IA por hora de trabajo (gasto en IA ÷ horas de Redmine), no un gráfico que haya que interpretar. Se descartó un nomograma (rectas de €/h constante): no se entendía.
- Cada fila responde a tres preguntas: cuánto (gasto y horas), cuánto por hora frente a la media (barra con una raya vertical = media del área) y hacia dónde va (6 meses en minicolumnas con **escala común**, y la variación frente al mes anterior).
- Fila total del área al pie. Debajo, la definición de la métrica en una línea y que «no es buena ni mala por sí misma».
- Solo se marca en lápiz rojo lo que supera la media en más de un 30 %. Mes abierto: cifras y barras en grafito (sin rayado: con todo abierto, rayar solo añade ruido); periodo cerrado: tinta.
- El `lead` es el hallazgo, calculado. Controles: periodo (mes, mes anterior, últimos 3 meses), cliente y Coste/Catálogo.
- Al pulsar una fila, su detalle debajo: frase con cifras y una lectura, tabla por tarea de Redmine, pull requests con más gasto con reparto por rol (sin nombres, D59) y, solo para managers, reparto por persona (D10).

## Informe de cliente (`/reports`, manager)

- La pantalla es **una vista previa del documento tal y como se imprime**: una hoja de papel (ancho A4) con controles encima. Se eligen el cliente, el mes y el nivel de detalle: Proyectos, Tareas, o Tareas, PR y modelos (D49).
- Dos acciones: «Imprimir o guardar en PDF», que usa el diálogo del navegador con estilos de impresión que dejan solo la hoja (D69), y «Descargar Excel».
- **La hoja siempre va en claro**, también con la app en oscuro: es papel.
- **El documento**:
  - Arriba, el emisor y la fecha. Luego el cliente en grande, el mes y una frase con el total: coste de IA, horas, IA por hora, número de proyectos y la cifra a precio de catálogo.
  - Una tabla por proyecto con su total. Después, por proyecto, sus tareas de Redmine; las PR van debajo de cada tarea y los modelos, en una línea.
  - Al pie, «Cómo leer este informe» (coste frente a catálogo, horas de Redmine y qué cuenta como coste de una PR) y la fecha de cierre.
- **Sin nombres de personas ni Licencias** (D10, D59, D61).
- **Mes abierto = borrador**: el documento va a lápiz, con un recuadro «Borrador. Diciembre sigue abierto…», y el botón dice «Imprimir borrador».

## Personas (`/settings/people`, manager)

- Una tabla editable en línea: persona y acceso (que viene de Keycloak, solo lectura), rol en los proyectos (para el desglose de la PR, D37/D63), jornada, usuario de GitHub, usuario de Redmine y estado de sus equipos.
- Quien entra por primera vez se da de alta solo (D63) y aparece con un aviso en rojo («Sara Lozano es nueva: falta su rol»). Su «Sin rol» va a lápiz en rojo.
- **Los cambios no se guardan sueltos**: las filas cambiadas se resaltan y abajo aparece «N cambios sin guardar», con la lista en lenguaje claro («Diego Romero: jornada de 8 h a 6 h») y que cuentan desde hoy, sin tocar días confirmados ni meses cerrados.
- La clave de Redmine no se edita aquí: la pone cada persona en sus Ajustes.

## Dimensionar planes (`/plan-sizing`, manager)

- Va colgando de Planes en la navegación («Planes › Dimensionar»), que solo aparece dentro de esa sección. El pie de Planes también enlaza aquí.
- **La entradilla da la conclusión**: cuánto se dejó al mes en asientos sin usar y por qué ninguna plantilla más cara ahorra. En Copilot, el extra cuesta lo mismo que la cuota incluida (0,01 $ por crédito, D61/D74), así que Copilot 39 nunca sale más barato que Copilot 19.
- **Fila por persona**:
  - Tres barras finas, una por cada mes cerrado, en una escala común de créditos, con una raya en la cuota incluida de su plantilla. Dentro de lo incluido van en tinta y el extra en grafito.
  - Después vienen la media (% de lo incluido, con «poco uso», «al límite» o «paga extra»), el asiento sin usar al mes y una sugerencia a lápiz.
- **Al pulsar una persona**: el razonamiento en una frase y una tabla mes a mes con lo que habría costado el mismo uso con cada plantilla; la más barata, en negrita. Luego, «Cambiar en Planes» y el recordatorio de que Forge nunca cambia nada solo (D51).
- **Las sugerencias son honestas**:
  - «Volver a Copilot 19» si una subida no ahorra.
  - «Mantener: el extra no encarece» para quien paga extra.
  - «Pregúntale si le sirve» para el poco uso, porque no hay plantilla más barata y sin asiento se quedaría sin Copilot.
  - «Pocos datos» si solo hay un mes.
- Filtros: Todas, Con sugerencia, Poco uso, y Al límite o con extra. Claude Enterprise y LiteLLM explican en una frase por qué no hay nada que dimensionar.
- **Sin rojo**: pasar de lo incluido no es un error ni algo pendiente. También se ha quitado de Planes.

## Cierre de mes (`/period-close`, manager)

- Es el momento en que **todo el mes pasa de lápiz a tinta**. Mientras está abierto, el título va a lápiz («Cierre de diciembre») y la entradilla dice en una frase qué falta para cerrar.
- **Días confirmados por persona**:
  - Una fila por persona con la tira de los 31 días: tinta si está confirmado, rayado a lápiz si tiene uso sin confirmar, raya baja si es laborable sin uso, y en blanco los fines de semana y festivos.
  - A la derecha, «19 de 19» o «Faltan el 22 y el 23» en rojo.
  - El manager no confirma por nadie; Forge les recuerda los días pendientes en Inicio y en la statusline.
- **Valoración**: modelos sin decidir, que se resuelven en línea igual que en Catálogo; usos sin precio; y aviso de equipos sin conexión desde antes de fin de mes. Este aviso no impide cerrar: lo que llegue tarde va a ajustes (D55).
- **Cuadre** por suscripción, en dólares: pagado = coste de los usos + asiento sin consumir (a Licencias). Debajo, el total en euros al cambio del BCE del último día y los **Ajustes de meses anteriores** que se publican con este cierre.
- **Una acción principal**:
  - «Cerrar diciembre». Un modelo sin decidir la bloquea.
  - Con días sin confirmar se puede cerrar, pero hay que marcar que se entiende qué pasa con ellos. El botón dice «Cerrar con 3 días a lápiz».
  - Al cerrar, las tiras se entintan de golpe, persona a persona, y el título pasa a tinta. Los días cerrados sin confirmar quedan como cuadro hueco en tinta, distintos de los confirmados.
- **Reabrir** pide un motivo, solo vale para el último mes cerrado y queda en el **Historial** con la versión de las cifras.

## Ajustes (`/settings`, todos)

- Cuatro pestañas, como en Catálogo: **Cuenta**, **Equipos**, **Mis carpetas** y **Privacidad**. Un número a lápiz rojo en la pestaña avisa de algo por resolver: un equipo sin envíos o la falta de clave de Redmine.
- **Cuenta**:
  - Redmine muestra con qué usuario estás conectado, la clave enmascarada y el último envío. Puedes cambiar la clave, con validación en línea, o quitarla. Si la quitas, se explica qué pasa: los días se confirman igual y las horas quedan pendientes.
  - Usuario de GitHub, para reconocer tus PR y revisiones. En la PR no sale tu nombre.
  - «Tu ficha»: jornada, rol en los proyectos y acceso, solo lectura porque los mantiene un manager en Personas.
- **Equipos**:
  - Una fila por equipo que se despliega para ver sus herramientas, qué lee de cada una y su estado.
  - El equipo sin envíos sale en rojo y desplegado, con el arreglo («ejecuta `forge doctor`») y la tranquilidad de que no se pierde nada.
  - Se dice cuántos usos se descartaron en el equipo por ser de canales que no paga Hiberus.
  - Quitar un equipo pide confirmar en línea y dice qué consecuencias tiene. «Añadir un equipo» muestra el comando de instalación.
- **Mis carpetas**:
  - Las reglas personales, separadas en carpetas y repositorios, con su origen («Respondiste en «Mi día» el 3 de diciembre») y su uso del mes.
  - Al borrar una, queda tachada a lápiz con la opción de deshacer, y se aclara que no toca los días confirmados.
- **Privacidad**:
  - Es la parte más cuidada de la pantalla: un uso de IA **tal cual sale del equipo**. Cada campo va en una línea con su valor en monoespaciada y, al lado, una nota a lápiz que explica para qué sirve. Al pulsar una línea, se resalta y su nota pasa a tinta.
  - «Ver el JSON» muestra el evento completo.
  - Cierra con «No hay ningún campo para el texto de la conversación», una tabla de «Quién ve qué» y la advertencia del equipo pequeño (D79).

## Lecciones de la revisión visual (2026-12-06)

- Números en es-ES con `useGrouping: 'always'`: por defecto `Intl` no agrupa los de 4 cifras («1877,15 €»).
- En oscuro, el control activo con subrayador translúcido lleva texto en `ink` (claro), no oscuro.
- El rayado a lápiz es para «una parte sin confirmar dentro de algo en tinta», no para todo un periodo abierto.
- Barras que se comparan entre sí comparten escala: en «Tus planes», Claude Enterprise y LiteLLM se miden en la misma escala de euros. Copilot va aparte porque se mide en créditos frente a su cuota.
- La selección de un día en una tira se marca en la etiqueta con el subrayador, no con un fondo detrás de la barra.
- Tablas como rejilla (`display:grid` con `role="table"`), con columnas fijas para números y `nowrap` en importes y carpetas. Así no se rompen «portal-proveedores» ni «684,20 €».
- Formularios en línea: campos con `min-width:0`. Las etiquetas de un `select` se mantienen cortas («Puerto de Bilbao (nuevo)»).
- En Planes, el corte entre mes cerrado y mes abierto parte la barra aunque el plan siga igual: la tinta termina en noviembre y el lápiz empieza en diciembre.
- Un pie de acción (nota y botón) no debe partirse: la nota es flexible y el botón `flex:none`.
- Un estado confirmado cambia también el texto, no solo el color: «6 h 30 enviadas a Redmine en 3 proyectos».
- Si no hay sugerencia, no se ofrece «Confirmar». Se dice que no hay parecido y la acción principal pasa a ser la otra.
- Una barra sin etiquetas no explica nada: los 5 días de «todo en tinta» llevan día y ✓.
- La navegación es la misma en todas las pantallas de manager. Las cuatro secciones de gestión van bajo «Gestión», en el mismo orden en todas, y Ajustes queda aparte.
- Resuelto: en móvil la navegación ocupaba la primera pantalla. Ahora es una barra de una línea (ver «Navegación de manager»).

## Resto de la app

- **Personal**: aireado, una idea por bloque, la pauta de 24 px sin líneas visibles. La tira del mes aparece también en Inicio.
- **Manager**: denso tipo libro mayor; filas a la pauta, cifras alineadas, lápiz/tinta indica provisional/cerrado. Jerarquía tipográfica en vez de tarjetas.
- **Formas**: radio 4 px solo en controles; sin sombras, sin degradados, sin cuadrícula de tarjetas idénticas.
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
