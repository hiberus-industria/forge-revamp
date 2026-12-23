# 11 · Reglas de lectura: referencias, notas, titulares y diagnósticos

> **Cambia con F4** (D211, D212): turnos, regla R3 y estados de dispositivo. Describe lo que corre hoy; el diseño nuevo está en `12-telemetry.md` y cada paquete de `docs/phases/phase-4.md` actualiza su parte.

> Decisiones D106 (reglas de lectura) y D107 (límite de contexto y compactaciones de Claude Code), 2026-12-09.
>
> Reúne **todo texto o color que Forge calcula** a partir de los datos: qué regla lo produce, con qué datos, qué umbral y qué frase sale. Nada de lo que muestre la SPA puede quedar fuera de este documento. Si una pantalla necesita un texto que no está aquí, primero se añade la regla.

## 0. Resumen

**Principio.** Ningún texto se escribe con IA (D94). Todo sale de una regla con umbral fijo y una plantilla de texto. Los umbrales están en la configuración de `reporting` y se revisan tras el primer mes.

**Inconsistencias que resuelve:**

| # | Inconsistencia | Resolución |
|---|---|---|
| I1 | Las notas del prototipo hablan del **80 %** de contexto; la regla, la leyenda, la statusline y el rojo, del **70 %** | **70 %** en todo. La nota da el pico real («hasta el 84 %»), no otro umbral |
| I2 | «Una sesión de dos días sin reiniciar» no sale de ninguna regla | Es **Contexto alto**: la plantilla dice la duración de la sesión cuando pasa de un día. No hay sexta regla |
| I3 | «Sobre la mitad», «casi cuatro veces», «más del triple»: redondeos libres | Cifras exactas: «3,8 veces lo normal» (un decimal), «el 46 % del coste» |
| I4 | La misma nota se redacta distinto en Tu trabajo, Issues y la ficha | Una nota = **hecho** + **consejo fijo** de su regla. Issues muestra solo el hecho y la ficha usa el hecho como segunda frase de la entradilla |
| I5 | El hallazgo de Equipo («las sesiones con el contexto lleno cuestan el doble») no sale de ninguna vista | Catálogo fijo de **cuatro hallazgos candidatos** con regla de selección (§ 5) |
| I6 | «Dos Feature típicas» y «trazo típico de cada tipo»: sin definir | La issue entregada cuyo coste está más cerca de la mediana de su grupo (§ 5.3) |
| I7 | Notas de Proyectos («Sube un 26 %… La mitad es el modelo de simulación», «Sube cada mes desde junio») sin regla | Dos reglas: **variación** y **concentración**. La de tendencia queda descartada (§ 6) |
| I8 | «Ubuntu en WSL sí envía, así que falla Forge en Windows» es una deducción que Forge no puede hacer: no sabe que dos dispositivos comparten máquina | El diagnóstico sale del **heartbeat**. Que otro dispositivo de la persona sí envía se dice como un hecho, sin sacar conclusiones (§ 7) |
| I9 | «Sin envíos > 48 h» marca en rojo a quien está de vacaciones | En rojo solo **sin heartbeat**. Con heartbeat y sin usos, el estado es «Sin uso desde…», en grafito (§ 7) |
| I10 | Sesión en rojo «desde el 70 %» en la tabla de la ficha, frente a la regla de 3 llamadas | Una sola definición de **sesión con contexto alto** (§ 1), usada en la regla, el trazo, la tabla y Equipo |
| I11 | D94 descarta la «previsión de coste» y D82 enseña la previsión del mes | D82 se mantiene: es lineal y solo del mes de la persona. D94 se refiere a predecir el coste de issues o proyectos |
| I12 | Para Copilot, `models.dev` da la ventana del modelo, pero Copilot recorta el prompt por modelo (p. ej. 200.000 para Claude Opus 5.5): el % sale por debajo de lo real y R1 casi no salta | **Límite efectivo** (§ 1): campo opcional `contextLimit` en el contrato (D107) |
| I13 | La compactación por «caída del contexto > 50 %» no detecta compactaciones en sesiones pequeñas: tras compactar, el system prompt y las herramientas (~25.000 tokens) dominan y el contexto no baja (prueba del 2026-12-09) | Sin heurística: todas las herramientas del MVP marcan la compactación (Claude Code con `compact_boundary`, D107) |
| I14 | En Claude Code la llamada de compactación no está en el transcript principal: su coste se perdía | El recolector lee también `subagents/model-calls/` (D107) |
| I15 | «Esfuerzo alto en turnos cortos» se medía sobre la semana de la persona y se anotaba en la issue que más aportaba: la cifra de la nota no era de esa issue | Se evalúa por issue, como las demás reglas |

## 1. Definiciones comunes

| Término | Definición | Datos |
|---|---|---|
| Llamada | Un evento de uso (una petición al modelo) | contrato `usage-event.v1` |
| Sesión | Las llamadas con el mismo `sessionId` del harness. Los subagentes cuentan en la sesión padre: si el harness les abre sesión propia, se agrupan en la raíz por `session.parentExternalId` (D109). Reanudar una sesión (`--resume`) es la misma sesión | `sessionId` |
| Turno | Desde una llamada `initiator = user` hasta la siguiente del mismo tipo. Lo abre un mensaje que la persona envía con el agente parado o en cola; uno escrito durante el turno (*steering*) no abre otro (D113). Verificado por sondas en Claude Code, Copilot CLI y opencode. Un turno no sale de su sesión y pertenece a la semana de su primera llamada; sus llamadas de subagente cuentan en él. Su **esfuerzo** es el de su llamada `user`. Si `initiator` es nulo, no hay turnos y las reglas que los usan no se evalúan | `initiator` (D89) |
| Contexto de una llamada | `input + cacheRead + cacheWrite`, sobre el **límite efectivo** | tokens |
| Límite efectivo | El primero que exista: `contextLimit` del evento (lo que el harness permite de verdad); el último `contextLimit` visto antes de la llamada para el mismo proveedor y modelo o, si no hay, el primero posterior (así Copilot CLI aprovecha el de VS Code, D184); `models.context_window` (models.dev). Sin ninguno no hay %, y el modelo no entra en las reglas de contexto | `contextLimit`, `models` (D107) |
| **Sesión con contexto alto** | Sesión con **3 o más llamadas con el contexto ≥ 70 %** (el mismo umbral que la statusline) sin compactar ni empezar sesión nueva entre ellas. Es lo que sale en rojo en el trazo, en la tabla de la ficha, en Equipo y en la regla | — |
| Compactación | Llamada `initiator = compaction`. Sin heurística: un harness que no la marca no cuenta compactaciones (solo el modo `inline` de VS Code) | `initiator` |
| Tasa de caché | `cacheRead / contexto`, sumado en la sesión | tokens |
| Denominador 0 | Si el denominador de una cifra es 0 (mediana, horas, periodo anterior, contexto), no hay cifra ni color: se muestra «sin referencia» o «sin horas», y la regla no se evalúa | — |
| Umbral frente a cifra mostrada | Los umbrales se comparan con el **valor exacto**; la cifra se muestra redondeada (un decimal en «veces», % entero). Puede verse «2,0 veces» en rojo si el valor es 2,04 | — |
| Coste de una issue | Suma de lo valorado de los usos imputados a la issue (D98), en € a coste para Hiberus | `valuation` |
| Issue entregada | D99 | GitHub |
| Día | Fecha en Europe/Madrid | — |
| **Lo normal** | Mediana de la medida en las issues **entregadas del mismo tipo** en los **últimos 6 meses** cerrados en el momento del cálculo, con **al menos 10** en la muestra de esa medida (invariante 11). Sin muestra suficiente: «Sin referencia» | `mv_work_units` |
| Veces lo normal | `valor / mediana`, con un decimal («3,8 veces lo normal»). Se usa también en issues en curso, con el coste hasta hoy | — |
| Peso en el coste | Coste de las llamadas **imputadas a la issue en la semana** que pertenecen a las sesiones o turnos que cumplen la regla, sobre el coste de la issue en la semana, en % entero. Una sesión que toca varias issues se evalúa entera (p. ej. si tiene contexto alto), pero a cada issue solo le pesa el coste de sus llamadas. Se dice solo si es ≥ 30 % | — |

## 2. Cobertura por herramienta

Qué reglas se pueden evaluar con cada harness. «—» significa que la regla ignora esos usos, sin avisar.

| Medida | Claude Code | Copilot CLI | Copilot VS Code | opencode v2 |
|---|---|---|---|---|
| Contexto por llamada | ✅ | ✅ (`assistant_usage_events`) | ✅ | ✅ |
| Turnos (`initiator = user`) | ✅ desde 2.1.304, solo en interactivo (con `-p` no hay `origin`) | ✅ desde 2026-07-23 (el *steering* no abre turno) | ✅ | ✅ (las filas `synthetic` no son turno) |
| Esfuerzo (`effort`) | ✅ | ✅ | ⚠️ solo si va en `request.options` | ✅ (`variant`) |
| Límite efectivo | models.dev | aprendido de VS Code, si no models.dev | ✅ `max_prompt_tokens` | models.dev |
| Compactación | ✅ `model-calls` (manual y automática verificadas, D113) | ✅ | ✅ (salvo modo `inline`) | ✅ |
| Caché | ✅ | ✅ | ✅ | ✅ |
| Subagentes | ✅ | ✅ | ✅ | ✅ |
| Aviso en vivo | statusline | — | — | toast |

Kiro (fase posterior) no tiene tokens: queda fuera de todas las reglas de forma de trabajar y solo cuenta en coste.

Señales de resultado (D90): solo desde que se instala la GitHub App, sin backfill. Antes no hay PR, rondas ni CI, y las medianas tardan en formarse.

## 3. Grupo A · Lo normal de su tipo (referencias)

Dónde se ve: trazo (banda gris), etiqueta de la issue, ficha, comentario de la PR y Equipo.

| Medida | Cálculo | Muestra | En rojo si |
|---|---|---|---|
| Coste de IA | coste de la issue | entregadas | > 2× lo normal (es la regla **Issue cara**, § 4) |
| Duración | días naturales de la rama creada al último merge (D182) | entregadas con PR mergeada (D99) | > 2× |
| Rondas de revisión | commits distintos revisados por humanos (D90) | ídem | > 2× |
| Horas en Redmine | horas imputadas a la tarea frente a las estimadas, solo si la tarea tiene una única issue (D181) | issues con estimación | > 2× la estimación |
| Contexto máximo | máx. % de contexto de sus sesiones | entregadas | > 2× (o sesión con contexto alto) |
| Turnos de la persona | número de turnos | con `initiator` | > 2× |
| Caché | tasa de caché | entregadas | < la mitad de lo normal |
| Subagentes | % del coste en subagentes | entregadas | sin rojo (es un dato, no un problema) |
| Tamaño de la PR | ± líneas, ficheros, commits | con PR | sin rojo |
| De lista a merge | horas | con PR mergeada | > 2× |

**Banda de lo normal en el trazo**: empieza en la primera sesión de la issue y dura la mediana de la duración de su tipo.

## 4. Grupo B · Notas de la semana (cinco reglas)

Se evalúan sobre los usos de la persona en la semana (lunes a domingo). Cada regla produce como mucho una nota por issue y la issue muestra **una**: la de mayor peso en el coste; si empatan, va primero la que aparece antes en la tabla. Las notas van en grafito y a lápiz aunque comenten algo marcado en rojo.

**Forma de la nota**: **hecho** (con cifras) + **consejo** (frase fija de la regla). En Tu trabajo e Issues se lee al pasar por el icono de su fila; en la ficha, bajo su trazo (D208).

| # | Regla | Se cumple si… | Hecho (plantilla) | Consejo fijo |
|---|---|---|---|---|
| R1 | **Contexto alto** | Alguna sesión de la issue con contexto alto (§ 1) | «{Una sesión \| N sesiones}{ de D días \| de H h} por encima del 70 % de contexto, hasta el {pico} %.{ Ahí se fue el {peso} % del coste.}» | «Una sesión nueva con un resumen sale más barata.» |
| R2 | **Muchas compactaciones** | La issue acumula ≥ 3 compactaciones en la semana | «{N} compactaciones en {M} sesiones.» | «Partir el trabajo en sesiones más cortas evita resumir tantas veces.» |
| R3 | **Esfuerzo alto en turnos cortos** | > 30 % del coste de la issue en la semana va a turnos de ≤ 3 llamadas con `effort` `high` o `max` | «Esfuerzo {máximo \| alto} en {N} turnos de una a tres llamadas: {importe}, el {peso} % de su coste esta semana.» | «Para preguntas cortas, con el esfuerzo medio basta.» |
| R4 | **Caché baja** | Una sesión de ≥ 10 llamadas con tasa de caché < 50 % | «{Una sesión \| N sesiones} con el {tasa} % de caché.» | «Cambiar de modelo o de instrucciones a mitad de sesión rompe la caché.» |
| R5 | **Issue cara** | Coste > 2× lo normal de su tipo (con referencia). Vale también en curso, con el coste hasta hoy | No es una nota: «{X,X}×» en rojo en la columna «Normal» (en texto, «{X,X} veces lo normal») | — |

R5 no es una nota: su cifra ya va en rojo junto al coste.

**Ejemplos del prototipo, reescritos** (cifras calculadas con los datos del propio prototipo):

| Antes | Después |
|---|---|
| «Dos días seguidos por encima del 80 % de contexto. Ahí se fue casi la mitad.» | «2 sesiones por encima del 70 % de contexto, hasta el 88 %. Ahí se fue el 44 % del coste. Una sesión nueva con un resumen sale más barata.» |
| «Una sesión de dos días sin reiniciar: 27 € antes de abrir la PR.» | «Una sesión de 2 días por encima del 70 % de contexto, hasta el 76 %. Ahí se fue el 80 % del coste. Una sesión nueva con un resumen sale más barata.» |
| «El jueves, una hora al 84 %. Una sesión nueva con un resumen sale más barata.» | «Una sesión de 1 h por encima del 70 % de contexto, hasta el 84 %. Una sesión nueva con un resumen sale más barata.» (peso del 16 %: no se dice) |
| «Esfuerzo máximo para preguntas de una o dos llamadas: con el medio basta.» | «Esfuerzo máximo en 6 turnos de una a tres llamadas: 1,10 €, el 46 % de su coste esta semana. Para preguntas cortas, con el esfuerzo medio basta.» |
| «Ya cuesta casi cuatro veces lo normal y sigue abierta.» (Issues) | Su nota de la semana (contexto alto); «3,9 veces lo normal» ya va en rojo junto al coste |
| «Tres sesiones largas con el contexto lleno.» | «3 sesiones por encima del 70 % de contexto, hasta el 86 %. Ahí se fue el 45 % del coste.» |

Sin nota, la fila no dice nada.

## 5. Grupo C · Titulares y entradillas

Cada pantalla abre con su conclusión (`h1`) y, solo si añade algo que no está debajo, su matiz (entradilla, D207). Las plantillas son fijas, con una variante para cuando no hay datos. El título se pinta sin punto final.

| Pantalla | `h1` | Entradilla |
|---|---|---|
| Tu trabajo | «Entregaste {N} issues por {coste}» · sin entregas: «Llevas {coste} en {N} issues en curso» · sin uso: «Nada esta semana». De otra persona (D92): «{Ana} entregó…», «{Ana} lleva…» | — (lo caro y la nota están en cada fila) |
| Issues | «{N} issues, {en curso} en curso y {entregadas} entregadas» · «Sin issues este mes» | — |
| Ficha | Título de la issue | — (lo normal, en «Frente a una {tipo} normal»; sin referencia, «Sus cifras» y «Se comparará cuando haya 10 {tipo} entregadas; van {N}.») |
| Equipo | El hallazgo elegido (§ 5.2) · sin hallazgo: «Una {tipo} cuesta {mediana} de mediana{ y tarda {días}}.» (el tipo con referencia y más entregadas) · ningún tipo con referencia: «Aún no hay 10 issues entregadas del mismo tipo para comparar.» · sin entregas: «Aún no hay issues entregadas {en {mes} \| de {mes} a {mes}}.» · con filtros y sin entregas: «Ninguna issue entregada cumple los filtros.» | La segunda medida del hallazgo (§ 5.2) · sin hallazgo: «Ningún grupo de 10 issues o más se separa al menos un 10 % del resto.» · ningún tipo con referencia: «{El tipo que más se acerca es {tipo}, con {N} \| Los tipos que más se acercan son {tipos}, con {N}}.» · sin entregas: «Una issue cuenta como entregada cuando se cierra como completada en GitHub.» |
| Proyectos | «{proyecto} usa un {%} % más de IA por hora que la media.» · desde el doble: «{proyecto} usa {X,X} veces la IA por hora de la media.» · con un solo proyecto con horas, o todos iguales: «{proyecto} usa {€} € de IA por hora de trabajo.» · sin horas: «{coste} de IA en {N proyectos}, sin horas en Redmine.» · sin gasto: «Aún no hay gasto por proyecto.» o, con usos sin tarea, «Ningún proyecto tiene gasto: falta imputarlo.» | Total del área: «En {mes}, el área {lleva \| gastó} {coste} de IA en {horas} horas: {€/h} € por hora.» (a tarifa API: «{importe} a tarifa API»). Si algún proyecto con gasto no tiene horas: «Los proyectos sin horas no entran en la media.» |
| Cierre de mes | Lo que bloquea («{mes} se puede cerrar en cuanto decidas {un modelo \| N modelos}.», «… en cuanto se valoren {N} usos.») o «{mes} se puede cerrar{, con {N días} sin confirmar}.» · todo listo: «{mes} está listo para cerrar.» · mes en curso: «{mes} se podrá cerrar a partir del 1 de {mes siguiente}.» · anterior abierto: «{mes} se podrá cerrar cuando se cierre el mes anterior.» · vista previa (D50): «Así quedará {mes} si lo cierras ahora.» · cerrado: «{mes} está cerrado.» (D197) | Quién tiene días sin confirmar («{Pablo y Javier} tienen {tres días} sin confirmar.»; con días pendientes y sin bloqueos: «Son de {…}; aún pueden confirmarlos.»). Vista previa: «Los {tres días} de {…} se quedan como están, sin horas en Redmine.» Cerrado: «{coste} de IA en {N} suscripciones. Ya puedes preparar los informes.» |
| Catálogo | «{Cinco} cosas por decidir» · «Una cosa por decidir» · «Nada por decidir» | — |
| Salud | Lo más urgente (§ 7) o «Todo llega.» | El plazo |
| Ajustes | En la pestaña del problema, lo que no funciona (§ 7), «Aún no tienes dispositivos.» o «Todo al día.»; en las demás, «Tu cuenta», «Tus dispositivos» y «Forge nunca lee tus prompts ni tu código» | Qué pasa con los datos |

### 5.1 Equipo · las cinco vistas
Tal cual en `09-api-spa.md` (coste y ciclo, qué salió, cómo se trabajó, modelo y esfuerzo, por herramienta). En Equipo la muestra es la del periodo filtrado, no la ventana de 6 meses de § 1. Rojo: subidas ≥ 25 % frente al periodo anterior; reaperturas o CI en rojo ≥ 10 %. Cada medida se define al pasar por su nombre (texto fijo). Las vistas 1 a 3 van en una tabla, «Por tipo de issue», con los tipos en columnas (D207).

- **Muestra**: cada medida usa la suya (D99) y necesita 10 issues; con menos, «sin referencia». Un tipo con menos de 10 entregadas no tiene columna: «Aún sin referencia: {tipo}, {N} de 10.».
- **Porcentajes de «Qué salió»**: CI en rojo y cerradas sin merge, sobre las PRs de las issues entregadas con una PR mergeada (una PR que cierra dos issues del grupo cuenta una vez); reabiertas, sobre las issues entregadas. La muestra se cuenta siempre en issues.
- **Sesiones con contexto alto**: el total del periodo en las issues del tipo, cada sesión una vez. El resto de «Cómo se trabajó» son medianas por issue.
- **Frente al periodo anterior**: con los mismos filtros, con 10 issues en los dos periodos y solo si todo el periodo anterior es posterior al lanzamiento (D201).
- **Por herramienta**: el coste es la mediana de la parte de la herramienta en las issues donde se usó; el resto cuenta en la dominante (D202, D206).
- **Cuánto falta**: si ningún tipo llega a 10, una hoja con cada tipo sustituye a las vistas 1–4: «{N} entregadas de 10», «sin referencia» y «Faltan {n}.» («Falta una.»).

### 5.2 Equipo · hallazgos (catálogo fijo)

Cada candidato compara dos grupos de issues **entregadas del mismo tipo** en el periodo. Solo se evalúa si **cada grupo tiene al menos 10 issues** y si su efecto (|ratio − 1|) es de **al menos el 10 %** (D204). De cada hallazgo se queda el tipo con más efecto (D205); se elige como titular el de mayor efecto y los dos siguientes ocupan las otras hojas. Si empatan, va primero el que aparece antes en la tabla. El efecto de una evolución es |variación| (un 18 % → 0,18). La nota de cada hoja es fija y define lo que se compara (p. ej. «Coste mediano de las Feature entregadas cada mes.»): Forge no explica por qué ni propone el experimento, eso es de la retro (D93). Si no queda ninguno, el titular es la vista 1: «Una {tipo} cuesta {mediana} de mediana y tarda {días}.».

| # | Hallazgo | Grupos | Medidas | Titular | Entradilla | Nota de su hoja |
|---|---|---|---|---|---|---|
| H1 | Contexto lleno | con ≥ 1 sesión con contexto alto / sin ninguna (sin las issues cuyo contexto no se conoce) | coste mediano; rondas | «Las sesiones con el contexto lleno cuestan {ratio} veces más.» | «Las {tipo} que las tienen pasan por {r1} rondas de revisión, frente a {r2} del resto.» | «{Tipo} entregadas según si alguna de sus sesiones tuvo 3 o más llamadas por encima del 70 % de contexto.» |
| H2 | Esfuerzo | esfuerzo dominante (el de más coste) `high`/`max` / `medium` o menos (sin las issues sin ese dato) | coste mediano; días | «En las {tipo}, el esfuerzo alto o máximo cuesta {ratio} veces más{ y tarda lo mismo \| y tarda {d1} días frente a {d2}}.» | La de las cifras | «{Tipo} entregadas según su esfuerzo dominante, el que se lleva más coste de la issue.» |
| H3 | Evolución | periodo actual / anterior de la misma duración (D201) | coste mediano | «Las {tipo} cuestan un {%} % {menos \| más} que {de junio a agosto \| en noviembre}.» | La de las cifras | «Coste mediano de las {tipo} entregadas en cada {mes \| periodo}.» |
| H4 | Compactaciones | ≥ 3 compactaciones / menos | coste mediano | «Las {tipo} con muchas compactaciones cuestan {ratio} veces más.» | La de las cifras | «{Tipo} entregadas según si acumulan 3 compactaciones o más.» |

- **A la baja** (H1, H2 y H4 con ratio < 1): «… un {%} % menos.» en lugar de «{ratio} veces más».
- **Segunda medida**: solo si también tiene 10 issues en cada grupo (D99). Sin ella, o si las rondas se ven iguales, H1 usa la entradilla de las cifras; H2 no dice nada de los días. «Tarda lo mismo» si las dos medianas se ven iguales con un decimal.
- **La de las cifras**: «{c1} de mediana, frente a {c2} {del resto \| con esfuerzo medio o bajo \| en noviembre \| de junio a agosto}.»
- **Hoja de H3**: una barra por mes de los dos periodos si todos los meses tienen 10 entregadas; si no, una por periodo.
- **Género**: «las Feature», «los Bug», «las issues sin tipo».

Son correlaciones: las plantillas describen («cuestan»), no atribuyen causa («porque»). Las comparaciones entre personas son solo para managers (D92).

### 5.3 Trazos típicos
«Dos {tipo} típicas» (una por grupo del hallazgo) y «Cómo es una issue normal de cada tipo»: en cada grupo, la **issue entregada cuyo coste está más cerca de la mediana**; si empatan, la más reciente (la de cierre más tardío). Los días, las rondas y el coste son los de esa issue, cada uno en su columna (sin PR mergeada, una raya). El eje es relativo: el día 1 es el de su primera sesión.

### 5.4 Feature por persona (solo managers)
Coste mediano, días, rondas, sesiones con contexto alto y % del coste con esfuerzo `max`, con ≥ 10 issues de la persona; quien tiene menos sale aparte, con cuántas lleva («4 de 10») y sin cifras. Una issue es de su persona de más coste (D203). Las sesiones y el esfuerzo son solo de sus usos en esas issues. La tabla sigue los filtros de periodo, cliente y herramienta, pero no el de persona. Rojo: coste mediano > 1,25× el del equipo, o ≥ 5 sesiones con contexto alto en el periodo.

## 6. Grupo D · Proyectos

- **IA por hora** = gasto en IA ÷ horas de Redmine del periodo. Rojo si supera en más de un 30 % la media del área. **Media del área** = Σ gasto ÷ Σ horas de los proyectos con horas en el periodo (la misma cifra de la entradilla «Total del área»). Un proyecto con horas y sin gasto cuenta en la media; uno con gasto y sin horas, no, y sale al final con «sin horas». El rojo vale también para cada tarea en el detalle.
- **Nota del detalle** (como mucho una por proyecto, en este orden):
  - **P1 Variación**: cambio ≥ 25 % de la IA por hora frente al periodo anterior: «{Sube \| Baja} un {%} % desde {periodo anterior}.» ({noviembre \| los 3 meses anteriores}) o, desde el doble, «Sube a {X,X} veces lo de {periodo anterior}.»; solo si todo el periodo anterior es posterior al lanzamiento (D201). Si además se cumple P2, se encadena: «… El {%} % es {tarea}.».
  - **P2 Concentración**: el proyecto tiene al menos dos tareas de Redmine con gasto y una acumula ≥ 50 % del gasto («Sin tarea» no cuenta como tarea): «El {%} % es {tarea}, con el {%h} % de las horas.».
- **Detalle del proyecto**: por tarea de Redmine, issues con más gasto y, solo managers, por persona. Sin frase propia: sus cifras ya están en la fila, también cuánto se separa de la media (D208).

## 7. Grupo E · Salud y dispositivos

El estado de un dispositivo sale del **último heartbeat** y del **último uso recibido**, nunca de comparar dispositivos entre sí.

| Estado | Se cumple si… | Color | Texto (Ajustes, para la persona / Salud, en su detalle) |
|---|---|---|---|
| **Sin conexión** | Dos días laborables enteros sin heartbeat (calendario laboral, D172); si otro dispositivo de la persona se conecta, en grafito y sin contar | rojo | «Tu {dispositivo} no se conecta desde el {día}.» / «Lo que uses en él llegará cuando vuelva. Si está encendido, ejecuta `forge doctor` en él.» Si otro dispositivo de la persona sí se conecta, se añade el hecho: «{Otro dispositivo} sí envía.» |
| **Sin uso** | Heartbeat al día, sin usos > 48 h y ningún recolector en pausa | grafito | «Sin uso desde el {día}.» (no cuenta como problema) |
| **Herramienta en pausa** | Algún recolector `paused` (D104) | rojo | «{herramienta} en pausa desde el {día}.» + qué pasa con los datos + plazo de retención |
| **Versión no probada** | Algún recolector `untested` | grafito | «Se lee. Falta su fixture.» |
| **Forge antiguo** | CLI < `minCliVersion` | rojo | «Forge {versión}: no recibe relecturas.» |
| **VS Code sin configurar** | Fallo (`fail`) de `doctor` en `vscode.settings`, `vscode.server_env` o `vscode.telemetry_file` (D133) | rojo | «No llega su Copilot de VS Code.» |
| **Usos descartados** | Contador de canales descartados > 0 (D58) | grafito | «{herramienta} con {canal}: no lo paga Hiberus.» |
| **Envío a Redmine fallido** (de la persona, no del dispositivo) | Sin clave o clave inválida (401) | rojo | «Forge no puede enviar tus horas a Redmine.» + «Cambia la clave en Cuenta: las horas pendientes se enviarán solas.» Cuenta en el contador de Ajustes. Un envío **rechazado** se ve en su día de Horas y cuenta en el contador de Horas (D167) |

Salud además lista, en este orden (D105): versiones por revisar (con «Se pierde en {días} días.» según la retención), relecturas, dispositivos, issues con tarea que no vale y servidor (job periódico atrasado: sin terminar bien en dos periodos (15 min los barridos de usos), o con pendientes sin motivo conocido > 1 h, D171; desde el 1 de noviembre, calendario laboral del año siguiente sin cargar: «Falta el calendario laboral de {año}.», D108).

`h1` de Salud: el problema con el plazo más corto. `h1` de Ajustes: el primer problema de la persona.

## 8. Grupo F · Avisos fuera de la SPA

| Dónde | Regla | Texto |
|---|---|---|
| Statusline (Claude Code) | % de contexto **instantáneo** ≥ 70 %, leído del JSON de la statusline (no espera a 3 llamadas: es un aviso en vivo) | `▲ contexto 78 %` |
| Statusline / toast | Tarea resuelta, sin tarea, días sin confirmar, cierre desde el día 25, recolector en pausa (D33, D50, D104) | según D33 |
| Comentario de la PR | Total, desglose por herramienta, tarea Redmine y, con referencia, «{X,X} veces lo normal de una {tipo}». Sin nombres | — |
| Cierre de mes | Por persona, días con uso sin confirmar (laborables o no, D108): «Faltan el {días}.» (vista previa: «Se cierra sin el {días}.»; cerrado: «Se cerró sin confirmar el {días}.», en grafito); dispositivo sin conexión o herramienta en pausa desde antes de fin de mes: «{dispositivo} sin conexión desde el {d}.», «{herramienta} en pausa desde el {d}: llegará como ajuste.», o varios del mismo tipo en una línea («{N} dispositivos sin conexión desde el {d más antiguo}.»), en grafito con enlace a Salud (D197) | — |
| Tu gasto del mes | Previsión lineal (D82, D145: total ÷ laborables transcurridos, hoy incluido, × laborables del mes; solo el mes de hoy): «A este ritmo, {importe} a fin de mes.» Sin rojo | — |

## 9. Todos los umbrales

Configuración de `reporting` (servidor) salvo los del CLI. Revisables tras el primer mes.

| Umbral | Valor | Usado en |
|---|---|---|
| Contexto alto (llamada) | 70 % | R1, trazo, tabla, Equipo, statusline |
| Contexto alto (llamadas por sesión) | 3 | sesión con contexto alto |
| Muchas compactaciones | 3 por issue y semana (R2); 3 en total en la issue (H4) | R2, H4 |
| Turno corto | ≤ 3 llamadas | R3 |
| Esfuerzo alto en turnos cortos | > 30 % del coste de la issue en la semana | R3 |
| Caché baja | < 50 % en sesiones de ≥ 10 llamadas | R4 |
| Issue cara / medida fuera de lo normal | > 2× la mediana | R5, ficha |
| Peso en el coste que se menciona | ≥ 30 % | notas |
| Muestra mínima | 10 issues | lo normal, hallazgos, por persona |
| Ventana de lo normal | 6 meses | lo normal |
| Proyectos: IA por hora | > 30 % sobre la media | rojo |
| Proyectos: variación | ≥ 25 % | P1 |
| Proyectos: concentración | ≥ 50 % | P2 |
| Equipo: efecto mínimo de un hallazgo | ≥ 10 % (D204) | H1–H4 |
| Equipo: subida | ≥ 25 % | rojo |
| Equipo: reaperturas / CI en rojo | ≥ 10 % | rojo |
| Persona: coste mediano | > 1,25× el del equipo | rojo |
| Persona: sesiones con contexto alto | ≥ 5 en el periodo | rojo |
| Dispositivo sin conexión | Dos días laborables sin heartbeat (D172) | Salud, Ajustes |
| Barrido atrasado | 15 min / 1 h | Salud |
| Calendario del año siguiente sin cargar | desde el 1 de noviembre | Salud (D108) |
| Formato no reconocido (CLI) | 20 % de ≥ 20 registros; 24 h sin eventos con actividad | D104 |

## 10. Read models

- `mv_session_stats` añade `context_limit` (el efectivo), `peak_context_pct`, `high_context` (bool), `high_context_cost`, `compactions` y `cache_rate`.
- `mv_work_units` añade `effort_dominant` y `high_context_sessions`.
- `v_context_limits`: tramos de vigencia del `contextLimit` visto por `(provider_raw, model_id)`, para el límite efectivo (D184).
- `mv_call_stats`: cada llamada con su sesión raíz, turno, tramo entre compactaciones y contexto; de ella salen las otras dos y las notas de la semana.
- Las notas de Issues y de la ficha se evalúan sobre la última semana con usos de la issue (D186).
- Las notas, los hallazgos y las notas de Proyectos **no se guardan**: se calculan al pedir el dashboard (bajo volumen, 7 personas). La API devuelve la regla y sus cifras (`{rule, facts}`) y la SPA rellena la plantilla: el texto vive en un solo sitio (`web/`).

## 11. Aplicado en el prototipo (2026-12-09)

1. **Tu trabajo, Issues y la ficha**: notas según § 4 (70 %, pico, peso en %, consejo fijo en Tu trabajo, solo el hecho en Issues). En «Endpoint de pedidos» la sesión de dos días sale en rojo los dos días.
2. **Tu trabajo**: entradilla «más del doble de lo normal» (umbral de R5). **Issues**: entradilla con la issue más cara frente a lo normal. **Ficha**: la entradilla añade el hecho de su nota.
3. **Equipo**: titular y entradilla según H1; hojas en orden de efecto (H2 esfuerzo, H3 evolución), notas fijas que definen lo comparado; resúmenes de los trazos típicos según § 5.3; notas de las cinco vistas, solo definiciones.
4. **Proyectos**: notas según P1 y P2; se quitan las de tendencia y las explicaciones que Forge no puede saber.
5. **Salud, Ajustes y Estados vacíos**: «Sin conexión» en lugar de «Sin envíos»; el WSL que sí envía, como hecho; un dispositivo conectado sin uso, en grafito.

## 12. Verificado y pendiente

- **Verificado (2026-12-09, Claude Code 2.1.340, sesión de prueba con Haiku):** la compactación deja `system/compact_boundary` (`trigger`, `preTokens`, `postTokens`, `durationMs`) en el transcript principal y la llamada que resume, con su `usage`, en `<sesión>/subagents/model-calls/calls.jsonl.record` (`attachment.type = model_call`, `source = compact`); fueron el 10 % del coste de la sesión. `/clear` abre un `sessionId` nuevo, enlazado con una línea `derived-from` (`via: clear`). En modo `-p` las líneas `user` no llevan `origin`.
- **Verificado (D113):** la compactación automática también va a `model-calls` (sonda 2.1.340); en los datos locales el fichero aparece desde 2.1.339, solo con `source = compact`.
- **Pendiente (P1.5):** confirmar en un fichero real que el span `chat` trae `copilot_chat.request.max_prompt_tokens`.

## 13. Descartado

| Qué | Por qué |
|---|---|
| Regla «sesión larga» (sesión de varios días sin reiniciar) | Lo caro de una sesión larga es el contexto: ya lo cubre R1 con la duración en el texto. Una sexta regla duplicaría notas |
| «… antes de abrir la PR» en las notas | Junta dos fuentes (sesiones y etapas de la PR) en una nota. El trazo ya dibuja el hito al lado de las sesiones |
| Notas de tendencia en Proyectos («sube cada mes desde junio», «por encima de la media los tres meses») | Requieren series de meses y reglas de racha. Con P1 basta para la retro |
| Deducir qué máquina falla comparando dispositivos («así que falla Forge en Windows») | Forge no sabe qué dispositivos comparten máquina y la deducción puede ser falsa. Se dice el hecho y se manda a `forge doctor` |
| Redondeos verbales («casi la mitad», «el triple») | Cada redondeo necesita su tabla de palabras. Las cifras exactas son igual de legibles y no engañan |
| Hallazgos libres o elegidos por IA | D94. El catálogo de § 5.2 se amplía añadiendo filas |
| Causalidad en los hallazgos («por eso cuestan más») | Con 7 personas son correlaciones. Se describen y la retro decide qué probar (D93) |
| Comparar con lo normal sin muestra suficiente, o con otros tipos | Invariante 11 y D93 |
| Deducir compactaciones por la caída del contexto | Falla en sesiones pequeñas (I13) y ya no hace falta: todas las herramientas del MVP las marcan |
| Leer `events.jsonl` de Copilot CLI para su límite de contexto | Lleva mensajes y respuestas (D89: no se abren ficheros nuevos con contenido). Se aprende el límite de VS Code para el mismo modelo |
| Notas de turnos y esfuerzo para usos sin `initiator` o `effort` (versiones antiguas, parte de VS Code) | No hay dato. La regla los ignora sin avisar |
| Contexto y forma de trabajar para Kiro | Solo créditos, sin tokens |
| Señales de GitHub anteriores a la instalación de la App | D90, D94 (sin backfill) |
