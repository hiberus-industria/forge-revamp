# 11 · Reglas de lectura: referencias, notas, titulares y diagnósticos

> Decisiones D106 (reglas de lectura) y D107 (límite de contexto y compactaciones).
>
> Reúne **todo texto o color que Forge calcula** a partir de los datos: qué regla lo produce, con qué datos, qué umbral y qué frase sale. Nada de lo que la SPA calcule puede quedar fuera de este documento, salvo lo que dice § 12. Si una pantalla necesita un texto que no está aquí, primero se añade la regla.

## 0. Resumen

**Principio.** Ningún texto se escribe con IA (D94). Todo sale de una regla con umbral fijo y una plantilla de texto. Los umbrales están en § 9 y se revisan tras el primer mes.

Reglas de redacción: cifras exactas («3,8 veces lo normal», «el 46 % del coste»), nunca redondeos verbales; un hecho es lo que Forge ve, no lo que deduce; y la misma cifra se calcula igual en todas las pantallas (§ 1).

## 1. Definiciones comunes

| Término | Definición | Datos |
|---|---|---|
| Llamada | Un evento de uso (una petición al modelo) | contrato `usage-event.v1` |
| Sesión | Las llamadas con el mismo `sessionId` del harness. Los subagentes cuentan en la sesión padre: si el harness les abre sesión propia, se agrupan en la raíz por `session.parentExternalId` (D109). Reanudar una sesión (`--resume`) es la misma sesión | `sessionId` |
| Contexto de una llamada | `input + cacheRead + cacheWrite`, sobre el **límite efectivo** | tokens |
| Límite efectivo | El primero que exista: `contextLimit` del evento (lo que el harness permite de verdad); el último `contextLimit` visto antes de la llamada para el mismo proveedor y modelo o, si no hay, el primero posterior (D184); `models.context_window` (models.dev). Solo Claude Code da el suyo; Copilot recorta el prompt por debajo de la ventana del modelo, así que su % sale algo bajo. Sin ninguno no hay %, y el modelo no entra en las reglas de contexto | `contextLimit`, `models` (D107) |
| **Sesión con contexto alto** | Sesión con **3 o más llamadas con el contexto ≥ 70 %** (el mismo umbral que la statusline) sin compactar ni empezar sesión nueva entre ellas. Para esto y para el pico solo cuentan las llamadas del hilo principal: ni las de subagentes ni las de compactación (D185). Es lo que sale en rojo en el trazo, en la tabla de la ficha, en Equipo y en la regla | — |
| Compactación | Llamada `initiator = compaction`. No se deduce del contexto: una herramienta que no la marca no cuenta compactaciones | `initiator` |
| Tasa de caché | `cacheRead / contexto`, sumado en la sesión | tokens |
| Denominador 0 | Si el denominador de una cifra es 0 (mediana, horas, periodo anterior, contexto), no hay cifra ni color: se muestra una raya (en las tablas de Equipo, «sin referencia» para un lector de pantalla) o «sin horas», y la regla no se evalúa. El peso en el coste no cuenta para esto (§ 4) | — |
| Umbral frente a cifra mostrada | Los umbrales se comparan con el **valor exacto**; la cifra se muestra redondeada (un decimal en «veces», % entero). Puede verse «2,0 veces» en rojo si el valor es 2,04 | — |
| Coste de una issue | Suma de lo valorado de los usos imputados a la issue (D98), en € a coste para Hiberus | `valuation` |
| Issue entregada | D99 | GitHub |
| Día | Fecha en Europe/Madrid | — |
| **Lo normal** | Mediana de la medida en las issues **entregadas del mismo tipo** en los **6 meses móviles** hasta el momento del cálculo (D183), con **al menos 10** en la muestra de esa medida (invariante 11). Sin muestra suficiente, una raya | `mv_work_units` |
| Veces lo normal | `valor / mediana`, con un decimal («3,8 veces lo normal»). Se usa también en issues en curso, con el coste hasta hoy | — |
| Peso en el coste | Coste de las llamadas **imputadas a la issue en la semana** que pertenecen a las sesiones que cumplen la regla, sobre el coste de la issue en la semana, en % entero. Una sesión que toca varias issues se evalúa entera (p. ej. si tiene contexto alto), pero a cada issue solo le pesa el coste de sus llamadas. Se dice solo si es ≥ 30 % | — |

## 2. Cobertura por herramienta

Qué reglas se pueden evaluar con cada harness. «—» significa que la regla ignora esos usos, sin avisar.

| Medida | Claude Code | Copilot (CLI y VS Code) | opencode v2 | Codex |
|---|---|---|---|---|
| Contexto por llamada | ✅ | ✅ | ✅ | ✅ |
| Esfuerzo (`effort`) | ✅ | ✅ | ⚠️ el de la sesión, no el de cada llamada | ✅ |
| Límite efectivo | ✅ `context_window_size` | models.dev | models.dev | models.dev |
| Compactación | ✅ | ✅ | ✅ | — (cuenta en el coste, sin marca propia) |
| Caché | ✅ | ✅ | ✅ | ✅ |
| Subagentes | ✅ | ✅ | ✅ | — |
| Aviso en vivo | statusline | — | toast | — |

De dónde sale cada dato: `12-telemetry.md` § Equivalencias. Codex de terminal vale 0 € (D213): entra en las reglas de forma de trabajar, pero no pesa en el coste.

Kiro (fase posterior) no tiene tokens: queda fuera de todas las reglas de forma de trabajar y solo cuenta en coste.

Señales de resultado (D90): solo desde que se instala la GitHub App: lo anterior no tiene PR, rondas ni CI, y las medianas tardan en formarse.

## 3. Grupo A · Lo normal de su tipo (referencias)

Dónde se ve: trazo (banda gris), columna «Normal» de Tu trabajo e Issues, ficha, comentario de la PR y Equipo.

| Medida | Cálculo | Muestra | En rojo si |
|---|---|---|---|
| Coste de IA | coste de la issue | entregadas | > 2× lo normal (es la regla **Issue cara**, § 4) |
| Duración | días naturales de la rama creada al último merge (D182) | entregadas con PR mergeada (D99) | > 2× |
| Rondas de revisión | commits distintos revisados por humanos (D90) | ídem | > 2× |
| Horas en Redmine | horas imputadas a la tarea frente a las estimadas, solo si la tarea tiene una única issue (D181) | issues con estimación | > 2× la estimación |
| Contexto máximo | máx. % de contexto de sus sesiones | entregadas | > 2× (o sesión con contexto alto) |
| Caché | tasa de caché | entregadas | < la mitad de lo normal |
| Subagentes | % del coste en subagentes | entregadas | sin rojo (es un dato, no un problema) |
| De lista a merge | horas | con PR mergeada | > 2× |

**Banda de lo normal en el trazo**: empieza en la primera sesión de la issue y dura la mediana de la duración de su tipo.

## 4. Grupo B · Notas de la semana (cuatro reglas)

En Tu trabajo se evalúan sobre los usos de la persona en la semana (lunes a domingo); en Issues y en la ficha, sobre la última semana con usos de la issue: en «Mías», con los de la persona; en «Todo el equipo» y en la ficha, con los de todos (D186). R1, R2 y R4 producen como mucho una nota cada una por issue y la issue muestra **una**: la de mayor peso en el coste; si empatan, va primero la que aparece antes en la tabla. Con coste 0 en la semana (p. ej. solo Codex de terminal, o modelos sin precio), R1, R2 y R4 se evalúan igual: su peso es 0 y no se dice. En la ficha, la nota va en grafito y a lápiz aunque comente algo marcado en rojo.

Los identificadores de las reglas (R1, R2, R4 y R5) son estables y no son correlativos.

**Forma de la nota**: **hecho** (con cifras) + **consejo** (frase fija de la regla). En Tu trabajo e Issues se lee al pasar por el icono de su fila; en la ficha, bajo su trazo (D208).

| # | Regla | Se cumple si… | Hecho (plantilla) | Consejo fijo |
|---|---|---|---|---|
| R1 | **Contexto alto** | Alguna sesión de la issue con contexto alto (§ 1) | «{Una sesión \| N sesiones}{ de D días \| de H h} por encima del 70 % de contexto, hasta el {pico} %.{ Ahí se fue el {peso} % del coste.}» | «Una sesión nueva con un resumen sale más barata.» |
| R2 | **Muchas compactaciones** | La issue acumula ≥ 3 compactaciones en la semana | «{N} compactaciones en {M} sesiones.» | «Partir el trabajo en sesiones más cortas evita resumir tantas veces.» |
| R4 | **Caché baja** | Una sesión de ≥ 10 llamadas con tasa de caché < 50 % | «{Una sesión \| N sesiones} con el {tasa} % de caché.» | «Cambiar de modelo o de instrucciones a mitad de sesión rompe la caché.» |
| R5 | **Issue cara** | Coste > 2× lo normal de su tipo (con referencia). Vale también en curso, con el coste hasta hoy | No es una nota: «{X,X}×» en rojo en la columna «Normal» (en texto, «{X,X} veces lo normal») | — |

R5 no es una nota: su cifra ya va en rojo junto al coste.

**Ejemplos:**

- «2 sesiones por encima del 70 % de contexto, hasta el 88 %. Ahí se fue el 44 % del coste. Una sesión nueva con un resumen sale más barata.»
- «Una sesión de 2 días por encima del 70 % de contexto, hasta el 76 %. Ahí se fue el 80 % del coste. Una sesión nueva con un resumen sale más barata.»
- «Una sesión de 1 h por encima del 70 % de contexto, hasta el 84 %. Una sesión nueva con un resumen sale más barata.» (peso del 16 %: no se dice)

Sin nota, la fila no dice nada.

## 5. Grupo C · Titulares y entradillas

Cada pantalla abre con su conclusión (`h1`) y, solo si añade algo que no está debajo, su matiz (entradilla, D207). Las plantillas son fijas, con una variante para cuando no hay datos. El título se pinta sin punto final. Si no se pudo leer aquello de lo que sale, el titular es el nombre de la pantalla, sin entradilla (D220).

| Pantalla | `h1` | Entradilla |
|---|---|---|
| Tu trabajo | «Entregaste {N} issues por {coste}» · sin entregas: «Llevas {coste} en {N} issues en curso» · sin uso: «Nada esta semana». De otra persona (D92): «{Ana} entregó…», «{Ana} lleva…» | «Semana del {d} al {d} de {mes}»; de otra persona, «{Ana}, semana del…» |
| Issues | «{N} issues, {en curso} en curso y {entregadas} entregadas» · «Sin issues este mes» | «En {mes}» |
| Ficha | Título de la issue | «{Tipo}, {etiquetas}, {estado}», p. ej. «Feature, entregada el viernes 18» (lo normal, en «Frente a una {tipo} normal»; sin referencia, «Sus cifras» y «Se comparará cuando haya 10 {tipo} entregadas; van {N}.») |
| Equipo | El hallazgo elegido (§ 5.2) · sin hallazgo: «Una {tipo} cuesta {mediana} de mediana{ y tarda {días}}.» (el tipo con referencia y más entregadas) · ningún tipo con referencia: «Aún no hay 10 issues entregadas del mismo tipo para comparar.» · sin entregas: «Aún no hay issues entregadas {en {mes} \| de {mes} a {mes}}.» · con filtros y sin entregas: «Ninguna issue entregada cumple los filtros.» | La segunda medida del hallazgo (§ 5.2) · sin hallazgo: «Ningún grupo de 10 issues o más se separa al menos un 10 % del resto.» · ningún tipo con referencia: «{El tipo que más se acerca es {tipo}, con {N} \| Los tipos que más se acercan son {tipos}, con {N}}.» · sin entregas: «Una issue cuenta como entregada cuando se cierra como completada en GitHub.» |
| Proyectos | «{proyecto} usa un {%} % más de IA por hora que la media.» · desde el doble: «{proyecto} usa {X,X} veces la IA por hora de la media.» · con un solo proyecto con horas, o todos iguales: «{proyecto} usa {€} € de IA por hora de trabajo.» · sin horas: «{coste} de IA en {N proyectos}, sin horas en Redmine.» · sin gasto: «Aún no hay gasto por proyecto.» o, con usos sin tarea, «Ningún proyecto tiene gasto: falta imputarlo.» | Total del área: «En {mes}, el área {lleva \| gastó} {coste} de IA en {horas} horas: {€/h} € por hora.» (a tarifa API: «{importe} a tarifa API»). Si algún proyecto con gasto no tiene horas: «Los proyectos sin horas no entran en la media.» |
| Cierre de mes | Lo que bloquea («{mes} se puede cerrar en cuanto decidas {un modelo \| N modelos}.», «{mes} se puede cerrar en cuanto se valoren {N} usos.») o «{mes} se puede cerrar, con {N días} sin confirmar.» · todo listo: «{mes} está listo para cerrar.» · mes en curso: «{mes} se podrá cerrar a partir del 1 de {mes siguiente}.» · anterior abierto: «{mes} se podrá cerrar cuando se cierre el mes anterior.» · vista previa (D50): «Así quedará {mes} si lo cierras ahora.» · cerrado: «{mes} está cerrado.» (D197) | Quién tiene días sin confirmar («{Pablo y Javier} tienen {tres días} sin confirmar.»; con días pendientes y sin bloqueos: «Son de {…}; aún pueden confirmarlos.»). Vista previa: «Los {tres días} de {…} se quedan como están, sin horas en Redmine.» Cerrado: «{coste} de IA en {N} suscripciones. Ya puedes preparar los informes.» |
| Catálogo | «Una cosa», «Dos cosas», «Tres cosas», «Cuatro cosas», «Cinco cosas» o «{N} cosas» + «por decidir» · «Nada por decidir» | «Sincronizado con Redmine hace un momento.», «Sincronizado con Redmine hace {N min \| N h}.» o «Sincronizado con Redmine el {d} de {mes}.» · nunca: «Sin sincronizar con Redmine.» · en marcha: «Sincronizando con Redmine…» · si falla: «No se pudo pedir la sincronización.» |
| Salud | Lo más urgente (§ 7) o «Todo llega.» | Herramienta: si le quedan días de diario, «Lo guardado se borra en {días} días.»; con 0, «Lo más antiguo guardado ya se ha borrado.»; en lo demás, nada. Trabajo fallido: «{error}. Falló {hace cuánto}.» (§ 12) Job atrasado: «Terminó bien por última vez {hace cuánto}.» o «Aún no ha terminado bien ninguna vez.» Dispositivo: «Lo que Forge haya guardado en él llegará cuando vuelva.» Usos rechazados: su herramienta y su motivo (§ 7). «Todo llega.»: «Las herramientas no dan problemas, los dispositivos se conectan y los barridos van al día.» |
| Ajustes | En la pestaña del problema, lo que no funciona (§ 7), «Aún no tienes dispositivos.» o «Todo al día.»; en las demás, «Tu cuenta», «Tus dispositivos» y «Forge nunca lee tus prompts ni tu código» | Qué pasa con los datos |

### 5.1 Equipo · las cinco vistas
Tal cual en `09-api-spa.md` (coste y ciclo, qué salió, cómo se trabajó, modelo y esfuerzo, por herramienta). En Equipo la muestra es la del periodo filtrado, no la ventana de 6 meses de § 1. Rojo: subidas ≥ 25 % frente al periodo anterior; reaperturas o CI en rojo ≥ 10 %. Cada medida se define al pasar por su nombre (texto fijo). Las vistas 1 a 3 van en una tabla, «Por tipo de issue», con los tipos en columnas (D207).

- **Muestra**: cada medida usa la suya (D99) y necesita 10 issues; con menos, una raya («sin referencia» para un lector de pantalla). Un tipo con menos de 10 entregadas no tiene columna: «Aún sin referencia: {tipo}, {N} de 10.».
- **Porcentajes de «Qué salió»**: CI en rojo y cerradas sin merge, sobre las PRs de las issues entregadas con una PR mergeada (una PR que cierra dos issues del grupo cuenta una vez); reabiertas, sobre las issues entregadas. La muestra se cuenta siempre en issues.
- **Sesiones con contexto alto**: el total del periodo en las issues del tipo, cada sesión una vez. El resto de «Cómo se trabajó» son medianas por issue.
- **Frente al periodo anterior**: con los mismos filtros, con 10 issues en los dos periodos y solo si el primer día del periodo anterior es el del lanzamiento o posterior (D201).
- **Por herramienta**: el coste es la mediana de la parte de la herramienta en las issues donde se usó; el resto cuenta en la dominante (D202, D206).
- **Cuánto falta**: si ningún tipo llega a 10, la hoja «Cuánto falta para comparar» sustituye a las vistas 1–4: «Con 10 entregadas de un tipo salen sus cifras.» y, por tipo, «{n} de 10» con los huecos que le faltan.

### 5.2 Equipo · hallazgos (catálogo fijo)

Cada candidato compara dos grupos de issues **entregadas del mismo tipo** en el periodo. Solo se evalúa si **cada grupo tiene al menos 10 issues** y si su efecto (|ratio − 1|) es de **al menos el 10 %** (D204). De cada hallazgo se queda el tipo con más efecto (D205); se elige como titular el de mayor efecto y los dos siguientes ocupan las otras hojas. Si empatan, va primero el que aparece antes en la tabla. El efecto de una evolución es |variación| (un 18 % → 0,18). La nota de cada hoja es fija y define lo que se compara (p. ej. «Coste mediano de las Feature entregadas en cada mes.»): Forge no explica por qué ni propone el experimento, eso es de la retro (D93). Si no queda ninguno, el titular es la vista 1: «Una {tipo} cuesta {mediana} de mediana{ y tarda {días}}.».

| # | Hallazgo | Grupos | Medidas | Titular | Entradilla | Nota de su hoja |
|---|---|---|---|---|---|---|
| H1 | Contexto lleno | con ≥ 1 sesión con contexto alto / sin ninguna (sin las issues cuyo contexto no se conoce) | coste mediano; rondas | «Las sesiones con el contexto lleno cuestan {ratio} veces más.» | «Las {tipo} que las tienen pasan por {r1} rondas de revisión, frente a {r2} del resto.» | «{Tipo} entregadas según si alguna de sus sesiones tuvo 3 o más llamadas por encima del 70 % de contexto.» |
| H2 | Esfuerzo | esfuerzo dominante (el de más coste) `high`/`max` / `medium` o menos (sin las issues sin ese dato) | coste mediano; días | «En las {tipo}, el esfuerzo alto o máximo cuesta {ratio} veces más{ y tarda lo mismo \| y tarda {d1} días frente a {d2} días}.» | La de las cifras | «{Tipo} entregadas según su esfuerzo dominante, el que se lleva más coste de la issue.» |
| H3 | Evolución | periodo actual / anterior de la misma duración (D201) | coste mediano | «Las {tipo} cuestan un {%} % {menos \| más} que {de junio a agosto \| en noviembre}.» | La de las cifras | «Coste mediano de las {tipo} entregadas en cada {mes \| periodo}.» |
| H4 | Compactaciones | ≥ 3 compactaciones / menos | coste mediano | «Las {tipo} con muchas compactaciones cuestan {ratio} veces más.» | La de las cifras | «{Tipo} entregadas según si acumulan 3 compactaciones o más.» |

- **A la baja** (H1, H2 y H4 con ratio < 1): «… un {%} % menos.» en lugar de «{ratio} veces más».
- **Segunda medida**: solo si también tiene 10 issues en cada grupo (D99). Sin ella, o si las rondas se ven iguales, H1 usa la entradilla de las cifras; H2 no dice nada de los días. «Tarda lo mismo» si las dos medianas se ven iguales con un decimal.
- **La de las cifras**: «{c1} de mediana, frente a {c2} {del resto \| con esfuerzo medio o bajo \| en noviembre \| de junio a agosto}.»
- **Hoja de H3**: una barra por mes de los dos periodos si todos los meses tienen 10 entregadas; si no, una por periodo.
- **Género**: «las Feature», «los Bug», «las issues sin tipo».

Son correlaciones: las plantillas describen («cuestan»), no atribuyen causa («porque»). Las comparaciones entre personas son solo para managers (D92).

### 5.3 Trazos típicos
«Dos {tipo} típicas, día a día» (una por grupo del hallazgo) y «Una issue normal de cada tipo»: en cada grupo, la **issue entregada cuyo coste está más cerca de la mediana**; si empatan, la más reciente (la de cierre más tardío). Los días, las rondas y el coste son los de esa issue, cada uno en su columna (sin PR mergeada, una raya; los días, enteros y 1 como mínimo, D182). El eje es relativo («día {N}»): el día 1 es el de su primera sesión.

### 5.4 Feature por persona (solo managers)
Coste mediano, días, rondas, sesiones con contexto alto y % del coste con esfuerzo `max`, con ≥ 10 issues de la persona; quien tiene menos sale aparte, con cuántas lleva («4 de 10») y sin cifras; también quien ha usado IA en el periodo sin entregar ninguna («0 de 10»). Una issue es de su persona de más coste (D203). Las sesiones y el esfuerzo son solo de sus usos en esas issues. La tabla sigue los filtros de periodo, cliente y herramienta, pero no el de persona. Rojo: coste mediano > 1,25× el del equipo, o ≥ 5 sesiones con contexto alto en el periodo.

## 6. Grupo D · Proyectos

- **IA por hora** = gasto en IA ÷ horas de Redmine del periodo. Rojo si supera en más de un 30 % la media del área. **Media del área** = Σ gasto ÷ Σ horas de los proyectos con horas en el periodo (la misma cifra de la entradilla «Total del área»). Un proyecto con horas y sin gasto cuenta en la media; uno con gasto y sin horas, no, y sale al final con «sin horas». El rojo vale también para cada tarea en el detalle.
- **Nota del detalle** (como mucho una por proyecto, en este orden):
  - **P1 Variación**: cambio ≥ 25 % de la IA por hora frente al periodo anterior: «{Sube \| Baja} un {%} % desde {periodo anterior}.» ({noviembre \| los 3 meses anteriores}) o, desde el doble, «Sube a {X,X} veces lo de {periodo anterior}.»; solo si el primer día del periodo anterior es el del lanzamiento o posterior (D201). Si además se cumple P2, se encadena: «… El {%} % es {tarea}.».
  - **P2 Concentración**: el proyecto tiene al menos dos tareas de Redmine con gasto y una acumula ≥ 50 % del gasto («Sin tarea» no cuenta como tarea): «El {%} % es {tarea}, con el {%h} % de las horas.».
- **Ficha del proyecto** (D209): por tarea de Redmine, issues con más gasto y, solo managers, por persona. Al lado, su IA por hora y «Un {%} % {más | menos} que la media del área, {€/h} €.»

## 7. Grupo E · Salud y dispositivos

El estado de un dispositivo sale del **último heartbeat** y del **último uso recibido**, nunca de comparar dispositivos entre sí. En los textos, {día} es «jueves 15» y {d}, «15»; si la fecha no es del mes en curso, los dos son «15 de octubre».

| Estado | Se cumple si… | Color | Texto (Ajustes, para la persona / Salud, en su detalle) |
|---|---|---|---|
| **Sin conexión** | Dos días laborables enteros sin heartbeat (calendario laboral, D172); si otro dispositivo de la persona se conecta, en grafito y sin contar, salvo que en su último heartbeat haya una herramienta en rojo: entonces cuenta y dice lo de esa herramienta | rojo | Ajustes: «Tu {dispositivo} no se conecta desde el {día}.», «Lo que Forge haya guardado en él llegará cuando vuelva.» y, en su hoja, «{Tu {otro} sí se conecta. }Si está encendido, compruébalo en él con:» `forge doctor`. Salud: «Sin conexión desde el {día}», «Lo que Forge haya guardado en él llegará cuando vuelva. Si está encendido, que lo compruebe con:» `forge doctor` |
| **Al día** | Herramienta en `ok` (D104) con algún uso | — | Solo en Ajustes: «Último uso {hace cuánto}» |
| **Sin usos todavía** | Herramienta en `ok` de la que ese dispositivo no ha enviado ningún uso | grafito | Solo en Ajustes: «Sin usos todavía» y «Si ya estaba abierta al activar Forge, ciérrala y vuelve a abrirla.»; con Copilot CLI, «Si ya tenías un terminal abierto al activar Forge, cierra su aplicación y vuelve a abrirla.»; con Copilot en VS Code, «Si VS Code ya estaba abierto al activar Forge, ciérralo y vuelve a abrirlo.»; con opencode, solo «Sin usos todavía» (no cuenta como problema) |
| **Sin uso** | Heartbeat al día, sin usos > 48 h y ninguna herramienta en los dos estados siguientes | tinta | «Sin uso desde el {día}.» (no cuenta como problema) |
| **No llega telemetría** | Alguna herramienta en `no_telemetry` (D104) | rojo | «No llega la telemetría de {herramienta} desde el {día}.»; en su fila de Ajustes, «No llega telemetría desde el {d}». Qué hacer, según el motivo. `config_missing` y `port_closed`: Ajustes, «Ejecuta `forge doctor --fix` en él.»; Salud, «Se repara en él con:» `forge doctor --fix`. `sessions_without_signals`: Ajustes, «Cierra {herramienta} y vuelve a abrirla. Si sigue igual, ejecuta `forge doctor --fix` en él.»; Salud, «Hay que cerrar {herramienta} y volver a abrirla. Si sigue igual, se repara en él con:» `forge doctor --fix`; con Copilot CLI, «Cierra la aplicación del terminal y VS Code y vuelve a abrirlos. …» y «Hay que cerrar la aplicación del terminal y VS Code y volver a abrirlos. …», porque el aviso no distingue cuál falla; con Copilot en VS Code, «Cierra VS Code y vuelve a abrirlo. …» y «Hay que cerrar VS Code y volver a abrirlo. …». `other_destination` y `managed` (D30, D211), en grafito y sin contar: Ajustes, «Envías la telemetría de {herramienta} a otro sitio: ese uso no se cuenta.» o «La telemetría de {herramienta} la configura tu empresa: ese uso no se cuenta.»; Salud, «La persona envía la telemetría de {herramienta} a otro sitio: ese uso no se cuenta.» o «La telemetría de {herramienta} la configura la empresa: ese uso no se cuenta.» |
| **Faltan llamadas** | Alguna herramienta en `missing_calls` (D104) | rojo | «Faltan llamadas de {herramienta} desde el {día}.»; en su fila de Ajustes, «Faltan llamadas desde el {d}». Sin tokens: «Forge guarda {N} días más lo que reconoció de las señales: al corregirlo se recupera lo que se pueda.» (sin días de diario, «Lo más antiguo guardado ya se ha borrado.») y «Se corrige con una versión nueva de Forge.»; en Salud, además, «Después, pide una relectura.» Con huecos en la numeración: «Algunas señales no llegaron y no se pueden recuperar.» y, en Ajustes, «Compruébalo en él con:» `forge doctor`; en Salud, «Que lo compruebe en él con:» `forge doctor`. Manda el motivo, case o no con el estado; sin motivo, en este estado y en el anterior, solo esa última frase |
| **Forge antiguo** | CLI < `minCliVersion` | rojo | Solo en Salud: «Forge {versión}, por debajo del mínimo», «No recibe relecturas. Se actualiza con:» `forge update` |
| **Usos descartados** | Contador de canales descartados > 0 (D58) | grafito | Ajustes: «Ha descartado {N} usos de {herramienta} con {canal}: no los paga Hiberus y no han salido del dispositivo.» Salud: «{N} usos descartados», «{herramienta} con {canal}: no lo paga Hiberus.» |
| **Usos rechazados** | El servidor ha rechazado usos de ese dispositivo en los últimos 30 días (D218), sin los `before_launch` | rojo | Solo en Salud: «{N} usos rechazados» («1 uso rechazado») y, por herramienta y motivo, «{N} de {herramienta}: {motivo}.» Motivos, de varios o de uno: `invalid`, «no tienen la forma que Forge espera» o «no tiene la forma que Forge espera»; `conflict`, «ya constan a nombre de otra persona» o «ya consta a nombre de otra persona»; `immutable_changed`, «llegaron otra vez con otra fecha u otro contexto» o «llegó otra vez con otra fecha u otro contexto»; `clock`, «la hora del equipo va adelantada»; `http_<código>`, «el servidor no admitió el envío ({código})». No suma al contador del menú |
| **Envío a Redmine fallido** (de la persona, no del dispositivo) | Sin clave o clave inválida (401) | rojo | Clave inválida: «Redmine ya no acepta tu clave. Cambia la clave en Cuenta: las horas pendientes se enviarán solas.» Sin clave: «Falta tu clave de Redmine. Los días se confirman igual, pero las horas quedan pendientes de envío hasta que la pongas.» Cuenta en el contador de Ajustes. Un envío **rechazado** se ve en su día de Horas y cuenta en el contador de Horas (D167) |

Salud además lista, en este orden (D105): herramientas por revisar, una fila por herramienta, versión y motivo, dispositivos, issues con una tarea que no vale, relecturas y, al lado, servidor (job periódico atrasado: sin terminar bien en su plazo (§ 9), o con pendientes sin motivo conocido > 1 h, D171; desde el 1 de noviembre, calendario laboral del año siguiente sin cargar: «Falta el calendario laboral de {año}.», D108).

`h1` de Salud, por este orden: una herramienta en «No llega telemetría» (sin las que van a otro sitio), una en «Faltan llamadas» (primero la que tenga menos días de diario), las dos con su frase de la tabla y el dispositivo («No llega la telemetría de {herramienta} en el {dispositivo} de {persona} desde el {día}.»; si son varios, «en {N} dispositivos»), un trabajo fallido («{Trabajo} ha fallado.»), un job atrasado («{Trabajo} va con retraso.»), un dispositivo sin conexión y uno con usos rechazados («Forge no admitió {N} usos del {dispositivo} de {persona}.»). `h1` de Ajustes: el primer problema de la persona, con «en tu {dispositivo}» si es de una herramienta; con varias en un dispositivo, antes la que no envía telemetría que la que tiene llamadas que faltan.

## 8. Grupo F · Avisos fuera de la SPA

| Dónde | Regla | Texto |
|---|---|---|
| Statusline (Claude Code) | % de contexto **instantáneo** ≥ 70 %, leído del JSON de la statusline (no espera a 3 llamadas: es un aviso en vivo) | `▲ contexto 78 %` |
| Statusline / toast | Tarea resuelta, sin tarea, días sin confirmar, cierre desde el día 25, herramienta sin telemetría o con llamadas que faltan (D33, D50, D104), envío parado | según D33 |
| Statusline, toast y `forge status` | Herramienta que Forge ha activado (`setup`, actualización o `doctor --fix`), hasta su primera señal y como mucho 7 días (D211). opencode, no: no lo necesita | `◇ reinicia {herramienta} para que Forge la cuente`; con Copilot CLI, `◇ cierra y abre la aplicación del terminal para que Forge cuente Copilot CLI` |
| Comentario de la PR | Total, desglose por herramienta, tarea Redmine y, con referencia, «{X,X} veces lo normal de una {tipo}». Sin nombres | — |
| Cierre de mes | Por persona, días con uso sin confirmar (laborables o no, D108): «Faltan el {días}.» (vista previa: «Se cierra sin el {días}.»; cerrado: «Se cerró sin confirmar el {días}.», en grafito); dispositivo sin conexión, o herramienta sin telemetría (salvo si va a otro sitio porque lo decidió la persona o lo fija su empresa) o con llamadas que faltan, desde antes de fin de mes: «{dispositivo} sin conexión desde el {d}.», «No llega la telemetría de {herramienta} desde el {d}.», «Faltan llamadas de {herramienta} desde el {d}.», o, con varios dispositivos o herramientas distintas del mismo tipo, en una línea (la misma herramienta en dos dispositivos es una, desde el día más antiguo; «{N} dispositivos sin conexión desde el {d más antiguo}.», «No llega la telemetría de {N} herramientas desde el {d más antiguo}.», «Faltan llamadas de {N} herramientas desde el {d más antiguo}.»), en grafito (D197) | — |
| Tu gasto del mes | Previsión lineal (D82, D145: total ÷ laborables transcurridos, hoy incluido, × laborables del mes; solo el mes de hoy): «A este ritmo, {importe} a fin de mes.» Sin rojo | — |

## 9. Todos los umbrales

Configuración de `reporting` (servidor), salvo los del CLI; el 70 % y las 3 llamadas del contexto alto, que están en `mv_session_stats`; el dispositivo sin conexión y los días del diario, en `identity`; los plazos de los jobs, en `server/src/main/health.ts`; y las 48 h sin uso, en la SPA. Revisables tras el primer mes.

| Umbral | Valor | Usado en |
|---|---|---|
| Contexto alto (llamada) | 70 % | R1, trazo, tabla, Equipo, statusline |
| Contexto alto (llamadas por sesión) | 3 | sesión con contexto alto |
| Muchas compactaciones | 3 por issue y semana (R2); 3 en total en la issue (H4) | R2, H4 |
| Caché baja | < 50 % en sesiones de ≥ 10 llamadas | R4 |
| Issue cara / medida fuera de lo normal | > 2× la mediana | R5, ficha |
| Peso en el coste que se menciona | ≥ 30 % | notas |
| Sesiones avisadas sin señales | 3 seguidas, 1 h después de la última | «No llega telemetría» (§ 7) |
| Dispositivo sin uso | 48 h | «Sin uso» (§ 7) |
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
| Job periódico atrasado (D171) | Sin terminar bien en 15 min (valoración e imputación), 30 min (GitHub y el comentario de las PRs), 2 h (Redmine y el envío pendiente), 24 h (las vistas) o 26 h (los precios); o con usos sin motivo conocido de más de 1 h | Salud |
| Calendario del año siguiente sin cargar | desde el 1 de noviembre | Salud (D108) |
| Faltan llamadas (CLI) | 24 h; la regla, en `12-telemetry.md` § Cuando no llega algo | D104 |
| Días que guarda el diario | 30 | «Faltan llamadas» (§ 7) |
| Aviso de reiniciar una herramienta (CLI) | hasta su primera señal, 7 días como mucho | Statusline, toast y `forge status` (D211) |

## 10. Read models

- `mv_session_stats` lleva `context_limit` (el efectivo), `peak_context_pct`, `high_context` (bool), `high_context_cost`, `compactions` y `cache_rate`.
- `mv_work_units` lleva `effort_dominant` y `high_context_sessions`.
- `v_context_limits`: tramos de vigencia del `contextLimit` visto por `(provider_raw, model_id)`, para el límite efectivo (D184).
- `mv_call_stats`: cada llamada con su sesión raíz, tramo entre compactaciones y contexto; de ella salen las otras dos y las notas de la semana.
- Las notas de Issues y de la ficha se evalúan sobre la última semana con usos de la issue (D186).
- Las notas, los hallazgos y las notas de Proyectos **no se guardan**: se calculan al pedir el dashboard (bajo volumen, 7 personas). La API devuelve la regla y sus cifras (`{rule, facts}`) y la SPA rellena la plantilla: el texto vive en un solo sitio (`web/`).

## 11. Descartado

| Qué | Por qué |
|---|---|
| Regla «sesión larga» (sesión de varios días sin reiniciar) | Lo caro de una sesión larga es el contexto: ya lo cubre R1 con la duración en el texto. Otra regla duplicaría notas |
| «… antes de abrir la PR» en las notas | Junta dos fuentes (sesiones y etapas de la PR) en una nota. El trazo ya dibuja el hito al lado de las sesiones |
| Notas de tendencia en Proyectos («sube cada mes desde junio», «por encima de la media los tres meses») | Requieren series de meses y reglas de racha. Con P1 basta para la retro |
| Deducir qué máquina falla comparando dispositivos («así que falla Forge en Windows») | Forge no sabe qué dispositivos comparten máquina y la deducción puede ser falsa. Se dice el hecho y se manda a `forge doctor` |
| Redondeos verbales («casi la mitad», «el triple») | Cada redondeo necesita su tabla de palabras. Las cifras exactas son igual de legibles y no engañan |
| Hallazgos libres o elegidos por IA | D94. El catálogo de § 5.2 se amplía añadiendo filas |
| Causalidad en los hallazgos («por eso cuestan más») | Con 7 personas son correlaciones. Se describen y la retro decide qué probar (D93) |
| Comparar con lo normal sin muestra suficiente, o con otros tipos | Invariante 11 y D93 |
| Deducir compactaciones por la caída del contexto | Falla en sesiones pequeñas: tras compactar, el system prompt y las herramientas (~25.000 tokens) dominan y el contexto no baja. Las herramientas las marcan |
| Notas sobre cuántos mensajes escribe la persona | Forge no lo mide (D212) |
| Contexto y forma de trabajar para Kiro | Solo créditos, sin tokens |
| Señales de GitHub anteriores a la instalación de la App | D90, D94 |

## 12. Grupo G · Estados y restas de cada pantalla

Textos que salen de un estado o de una resta, sin umbral estadístico. Los rótulos fijos, los vacíos, los errores de carga, los avisos de lo que se acaba de hacer y la consecuencia que enseña un diálogo no son reglas: están en `DESIGN.md` y en cada pantalla.

| Dónde | Regla | Texto |
|---|---|---|
| Todas · hace cuánto | Tiempo desde un instante | «hace un momento» · «hace {N} min» · «hace {N} h» · desde 24 h, «el {día}» («el jueves 15»; si no es del mes en curso, «el 15 de octubre») |
| Notas · duración | Si la nota es de una sola sesión (§ 4) | «de 1 día», «de {N} días» o «de {N} h»; nada por debajo de media hora |
| Trazo de la issue · lo que oye un lector de pantalla | Sesiones e hitos (D90) | «Sesión del {día}, {importe}{, contexto por encima del 70 %}» · «PR lista», «revisión», «CI en rojo», «merge» |
| Menú y «Buscar» · pendientes | Contadores del menú; el de Horas suma los días con un envío rechazado (D167) | «{N} días sin confirmar» · «{N} por decidir» · «{N} problemas» |
| Tu trabajo · Horas | El día más antiguo sin confirmar o, si no hay, el primero con un envío rechazado; y el cierre (D164) | «Confirmar el {día}», «{h}», «sin confirmar» o «sin confirmar en {N} días» · «Revisar el {día}», «Redmine no aceptó parte de tus horas.» · «Cierre de {mes} en {N} días.», «Cierre de {mes} hoy.» o «Cierre de {mes} pendiente.» |
| Tu trabajo · Primeros pasos | Pasos sin terminar | «Te falta 1 de los 3 primeros pasos.» o «Te faltan {N} de los 3 primeros pasos.», con el primero que falte: «Sin Forge en ningún dispositivo, tu mes seguirá en blanco.» · «Sin tu clave de Redmine, las horas que confirmes quedan pendientes de envío.» · «Te queda leer qué recoge Forge y qué no lee nunca.» |
| Primeros pasos · dispositivos | Los que han enviado alguna señal | «{dispositivo} conectado.» · «{dispositivo} y {dispositivo} conectados.» |
| Tu trabajo e Issues · coste compartido | Tu coste no es el total de la issue (D190) | «de {total}» |
| Issues · quién | Personas de la issue (D92) | «Tú», el nombre, «Otra persona» u «otras {N} personas» |
| Horas · clave | Sin poner o no válida (D162) | «Sin clave, tus horas no llegan a Redmine.» · «Redmine ya no acepta tu clave.»; con horas en espera, « Las que esperan se enviarán al guardarla.» |
| Horas · origen de una línea | De dónde sale la tarea (D71) | «Issue #{n}» o «Su issue» · «forge use, issue #{n}» o «forge use» · «A mano, issue #{n}» o «A mano» |
| Horas · grupo «Sin tarea» | Con qué se reconoce y cuánto uso tiene | La rama («sin rama» si no se sabe) · la carpeta («sin carpeta») · «Sin carpeta» · «{N} llamadas» |
| Horas · a qué se puede asignar | Tareas e issues de la persona | «Issue #{n} {título}», con «{repo}, tarea {tarea}» · si se corrigen las horas de una línea, al pasar por ellas, «Sugeridas: {h}» |
| Horas · asignado, pero sin tarea | La issue asignada no tiene una tarea válida (D67) | «Asignado a {issue}, pero sigue «Sin tarea»: {motivo}.» |
| Horas · días del mes | Estado del día, en el color y para un lector de pantalla | «confirmado», en tinta, también mientras se envía o se reintenta · «confirmado, Redmine no aceptó parte de las horas», en tinta con una raya roja · «sin confirmar», número y borde en rojo · «sin uso» y «sin jornada», en grafito |
| Horas · estado del día | Usos, confirmación, envío a Redmine (D160) y clave (D162) | «Sin uso de IA» · «Sin confirmar» · «Mes cerrado» · «Confirmado y enviado a Redmine» · «Confirmado, enviando a Redmine…» · «Confirmado, a la espera de tu clave de Redmine» · «Confirmado, reintentando el envío a Redmine», si solo hay fallos transitorios · «Confirmado, pero Redmine no aceptó parte de las horas» · «Confirmado» |
| Horas · cifra del día | Suma de sus líneas | «{h} en {N} tareas» · «Sin tareas todavía» · «Sin uso de IA» |
| Horas · jornada | Jornada − horas de Forge − lo que ya hay en Redmine (`05-attribution.md`). Nunca en rojo | «Te faltan {h} para tu jornada de {h}.» · «Te pasas {h} de tu jornada de {h}.» · «Jornada completa.», con « Cuenta {h} que ya tienes en Redmine.» si las hay · «Festivo: no hay jornada.» · «Día sin jornada.» |
| Horas · pie de un día confirmado | Estado del envío | «{h} en {N} tareas.» · «{h} enviadas a Redmine en {N} tareas.» · «{h} en {N} tareas, enviándose a Redmine.» · «…, sin enviar a Redmine.» · «{h} en {N} tareas. Parte no se pudo enviar: Forge lo reintenta cada hora.» · «Redmine no acepta {N} tareas. Reabre el día para corregirlas.» |
| Horas · botón de confirmar | Queda uso sin tarea | Al pasar por él, «Antes, asigna lo que está sin tarea» |
| Horas · línea que no se envió | Error del envío (D160) | «Redmine no la acepta: {error}. Reabre el día para corregirla.» · «No se pudo enviar. Forge lo reintenta cada hora.» |
| Horas · usos tras confirmar | Usos llegados después de confirmar (D150) | «Hay {N} usos nuevos desde que confirmaste. No cambian las horas enviadas: reabre el día si quieres repartirlos.» |
| Horas · issue sin tarea válida | Campo «Redmine» de la issue (D67) | «la issue #{n} no tiene tarea Redmine: su campo «Redmine» está vacío», «su campo «Redmine» no es una tarea que Forge conozca», «su campo «Redmine» tiene dos valores», «su tarea está cerrada» o «su tarea es de un proyecto que no está en Forge» |
| Horas · mes | Días confirmados y días pasados con uso sin confirmar | «{N} días confirmados. Falta confirmar el {d} y el {d}.» · «{N} días confirmados. Todo al día.» · «Ningún día confirmado.» |
| Cierre de mes · entradilla sin días pendientes | Lo demás que bloquea | «De momento, todo está confirmado.» (mes en curso) · «Lo demás está confirmado.» · «Lo demás está confirmado y valorado.» · «Todo está confirmado y valorado.» |
| Cierre de mes · nota del botón | Por qué no se puede cerrar o qué pasa al cerrar | «{Mes} aún no ha terminado.» · «Es anterior al lanzamiento de Forge.» · «Primero, el mes anterior.» · «Primero, decide el modelo pendiente.» o «Primero, decide los modelos pendientes.» · «Primero, hay que valorar todos los usos.» · «Antes de cerrar, verás cómo queda.» · «Las cifras de {mes} pasan a ser definitivas.» |
| Cierre de mes · modelos y usos | Lo que bloquea (D192) | «{N} modelos sin decidir» o «Modelos decididos» · «{N} usos sin valorar», por motivo: «Sin suscripción», «Sin precio», «Sin precio por crédito» o «Sin tipo de cambio» |
| Cierre de mes · coste por suscripción | Usos sin precio (D103) y ajustes (D194) | «{N} usos sin precio, a 0 €.» · «Ajuste de {mes}», «{N} usos que cambiaron tras cerrar {mes}.» |
| Cierre de mes · días por persona | Días confirmados sobre días con uso | «{n} de {N}» · para un lector de pantalla, «{persona}: {n} de {N} días confirmados» |
| Cierre de mes · unidades de una suscripción | Créditos o usos | «{N} créditos» o «{N} usos» |
| Cierre de mes · meses cerrados | Historial | «Cerrado el {fecha} por {persona \| ti}.» · «Reabierto el {fecha} por {persona \| ti}: «{motivo}».» |
| Cierre de mes e Informe · cliente archivado | Tuvo uso o ajustes en el mes (D86, D194) | «{cliente} (archivado)», al final |
| Catálogo · modelos | Alias pendiente o recién decidido; {mes}, el más antiguo que no se puede cerrar por ellos o, si no hay ninguno, el mes en curso | «Impiden cerrar {mes}», en rojo · la herramienta del alias o «En cualquier herramienta» · «Parece {modelo}» · «{N} usos» · decidido: «{modelo}», «Se valora a su precio.» o «Sin precio», «Sin tarifa API; sin coste si la herramienta no lo reporta.» |
| Catálogo · proyectos de Redmine | Últimas horas | «Redmine #{n}», con «horas el {día}», «sin horas recientes» o «descartado» |
| Catálogo · clientes y proyectos | Estado | «interno», «archivado» o «recién añadido» · «archivado», «recién dado de alta» o «cerrado en Redmine» |
| Catálogo · suscripciones | Precio vigente y su origen | «{X} $ por crédito» o «Sin precio por crédito» · «Tarifa API del modelo» · «0 €: la paga cada persona», si no la paga Hiberus, y una raya en su origen · «Lo que reporta la herramienta o la tarifa de {proveedor}» · «manual, desde el {fecha}» o «models.dev, cada día» · en su diálogo, «{X} $ desde el {fecha}» |
| Ajustes · clave no válida | 401 de Redmine | «Redmine ya no la acepta. Al cambiarla se envían las horas pendientes.», en rojo |
| Ajustes · dispositivo | § 7 | «Al día» · «Sin conexión desde el {día}» · «Sin uso desde el {día}» · «No llega la telemetría de {herramienta} desde el {día}» · «Faltan llamadas de {herramienta} desde el {día}» |
| Ajustes · dispositivo sin herramientas | Sin heartbeat, ninguna detectada o un Forge anterior, que no las manda | «Aún no ha enviado su primera señal.» · «No ha encontrado ninguna herramienta de IA.» · «Sin herramientas que enseñar todavía.» |
| Ajustes · Codex | Fijo, en su fila, si está detectado (D213) | «En la terminal va con tu cuenta: 0 € para Hiberus. Su tarifa API se ve en Proyectos.» |
| Ajustes · titular | El primer problema: clave, dispositivo, herramienta (§ 7) | «Forge no puede enviar tus horas a Redmine.» (clave sin poner o no válida) · «Aún no tienes dispositivos.», con «Añade uno para que Forge recoja tu uso de IA.» · «Todo al día.», con «Tus dispositivos se conectan y Redmine recibe tus horas.» («Tus dispositivos se conectan.» si el servidor no tiene Redmine o no se pudo leer la clave; «Tu {dispositivo} aún no ha enviado su primera señal.» si alguno la espera) |
| Ajustes · última señal y último envío | Último heartbeat y último envío a Redmine | «{SO}, Forge {versión}, última señal {hace cuánto}» · «{día}, a las {hora}» o «Ninguno todavía» |
| Ajustes · calendario laboral | Jornada, festivos y jornada reducida del año (D108) | «{h} de {día} a {día}, {h} los {día}» · «{d}, {d} y {d} de {mes}» · «Del {d} de {mes} al {d} de {mes}, {h}» · «Ninguno», «Ninguna» o «Aún sin cargar» |
| Ajustes · acceso | Rol | «Manager» o «Persona del equipo» |
| Ajustes · dispositivo recién añadido | Sin heartbeat todavía y con menos de dos días laborables desde su alta; después, «Sin conexión» desde el día de su alta (§ 7, D172) | «Esperando su primera señal», en grafito |
| Informe · titular, emisión y pie | Estado del mes | «Informe de {mes}», «Cerrado y listo para enviar.», «Emitido el {fecha}» y, al pie, «Cifras cerradas el {fecha}{, versión {N}}.» · «Borrador de {mes}», «Las cifras pueden cambiar hasta el cierre.», «Borrador del {fecha}» y, al pie, «Cifras provisionales a {fecha}.» |
| Informe · resumen | Totales del informe (D194) | «{coste} de IA en {h} horas de trabajo: {€/h} por hora, en {N} proyectos.» o, sin horas, «{coste} de IA en {N} proyectos, sin horas en Redmine.» + «A la tarifa API de los proveedores serían {importe}.» + con ajustes, «Además, {importe} de ajustes de {meses}.» · «{N} usos sin precio, a 0 €» (D103) |
| Informe · notas y modelos | Usos sin precio, ajustes y reparto del coste | «Los usos con un modelo sin precio cuentan a 0 €: no hay tarifa con la que valorarlos.» · «Los ajustes son usos de meses ya cerrados que llegaron o cambiaron después de su cierre.» · «{modelo} ({%} %), {modelo} ({%} %), otros ({%} %)» |
| Proyectos · frente a la media | Diferencia redondeada; en rojo si la IA por hora supera en más de un 30 % la media del área (§ 6) | «+{%} %», «−{%} %» o «igual» · en la ficha, si es igual: «Igual que la media del área, {€/h} €.» |
| Proyectos e informe · mes sin cerrar | Estado del mes | «{Mes}, mes abierto» · en el filtro del informe, «{Mes} (abierto)» |
| Proyectos · entradilla y total | Varios meses, sin gasto o con proyectos sin horas | «De {mes} a {mes}, el área…» · «Los usos se imputan por la rama de la issue o desde Horas.» · «La media cuenta {importe}: los proyectos con horas.» |
| Proyectos · días, para un lector de pantalla | Días con gasto | «{N} días con gasto; el mayor, {importe} el {día}.» · «Sin gasto en el periodo.» |
| Proyectos · botón del informe | Último mes cerrado o, si no hay, el abierto (D198) | «Informe de {mes}» o «Borrador de {mes}» |
| Ficha de issue · estado y tipo | Estado en GitHub | «en curso», «entregada el {día}» o «cerrada sin completar» · sin tipo: «Ponle tipo en GitHub y Forge la comparará con las de su tipo.» |
| Ficha de issue · hitos | Los de sus PR | «PR lista», «{N}.ª revisión», «CI en rojo» y «Merge»; con varias PR, «PR #{n} lista» y «Merge de la PR #{n}» |
| Ficha de issue · datos y sesiones | CI, reaperturas y número de sesiones (D90) | «En rojo antes del merge», en rojo · «Reabierta: {N} veces» · «Una sesión» o «{N} sesiones» |
| Ficha de issue · horas | Estimación de la tarea, si la tiene (D181) | «{h} est.» |
| Ficha de issue · esfuerzo y PR | Reparto del coste y tamaño | «alto {%} %, medio {%} %, sin dato {%} %» o «Sin datos» · «Modelo sin identificar» y «Otros {N} modelos» · «+{N} −{N} líneas en {N} ficheros» o «Tamaño sin datos» |
| Equipo · variación | Frente al periodo anterior | «{±%} % frente a {periodo}» o «igual frente a {periodo}» |
| Equipo · grupos de un hallazgo | Los dos lados de § 5.2 | «{Tipo} con el contexto lleno» y «{Tipo} sin contexto lleno» · «{Tipo} con esfuerzo alto o máximo» y «{Tipo} con esfuerzo medio o bajo» · «{Tipo} con 3 compactaciones o más» y «{Tipo} con menos de 3 compactaciones» · «{Tipo} en {mes}» o «{Tipo} de {mes} a {mes}», en cada periodo · sin tipo: «Issues sin tipo», «una issue sin tipo» |
| Equipo · muestra de cada columna o fila | Issues entregadas del periodo | «{N} entregadas» |
| Equipo · medidas | Mediana de días y de rondas | «menos de un día», «1 día» o «{N} días» · «1 ronda de revisión» o «{N} rondas de revisión» |
| Equipo · herramientas y esfuerzo | Muestra y reparto | «{N} issues, hacen falta 10» · «en ninguna issue es la de más coste» · «{%} % alto o máximo» · «{modelo}, alto o máximo», «{modelo}, medio o bajo» o «{modelo}, sin dato de esfuerzo» |
| Ficha de proyecto · titular | Fijo; la entradilla es la nota de § 6 | El nombre del proyecto · «Este proyecto no tiene uso de IA en el periodo» |
| Salud · `forge doctor` falla | Comprobaciones con error en el último heartbeat, sin las de una herramienta que ya sale por revisar (§ 7) | «forge doctor falla», «Falla: {comprobaciones}. El detalle, con:» `forge doctor` |
| Salud · issue con una tarea que no vale | Campo «Redmine» de la issue (D67) | «La tarea #{n} no existe», «… está cerrada», «… es de un proyecto fuera de Forge» o «El campo «Redmine» tiene valores distintos en sus proyectos», con «Su uso de IA no llega a ninguna tarea hasta que se corrija su campo «Redmine» en GitHub.» |
| Salud · relecturas | Avance (D104, D170) | «Sin dispositivos», «Hecha» o «{n} de {m}» · «{motivo}. La pidió {persona} {hace cuánto}.» · por dispositivo: «Forge antiguo, no la ejecuta», «En marcha» o «Con su próximo envío» |
| Salud · herramientas | Las que cuentan, una vez cada una aunque tengan varias filas (§ 7) | Título de su hoja: «{N} herramientas por revisar» o «Herramientas» |
| Salud · herramientas al día | Las versiones en `ok` que no fallan en ningún dispositivo; sin ninguna, nada | «Al día: {herramienta y versión}, {…} y {…}.» · «Todas al día: …», si no falla ninguna |
| Salud · dispositivos | § 7 | Título de su hoja: «{N} dispositivos con problemas» · `h1`: «El {dispositivo} de {persona} no se conecta desde el {día}.» |
| Salud · servidor | Última pasada, pendientes y fallos (D171) | Al día: «{Hace cuánto}» o «Aún no ha terminado bien» · con pendientes por decidir: «{N} usos pendientes. Faltan {N} modelos en Catálogo.»; por otros motivos, «{N} usos pendientes» · más de 1 h sin motivo: «{N} usos sin valorar» o «{N} usos sin imputar» · atrasado: «{error}» o «Atrasada» · trabajo fallido: «{error}» o «Falló» · «Ya no publica {proveedores}» · webhooks: «Último {hace cuánto}» o «Ninguno recibido» · en grafito, «Ninguno recibido» y «Aún no ha terminado bien» |
