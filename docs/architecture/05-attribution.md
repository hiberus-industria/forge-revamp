# 05 · Atribución (imputación automática + revisión diaria en «Horas»)

Objetivo: que el gasto con rama se impute **solo**, y que lo demás se resuelva en un ritual diario de un minuto que, de paso, prepara las horas de Redmine (D62). No hay reglas que gestionar (D85).

## Destino único: una tarea Redmine (D85)

Toda imputación de gasto y horas va a **una tarea Redmine** (`ChargeCode`) de un proyecto, de cliente o interno (D78). El proyecto y el cliente salen de la tarea. La **issue GitHub** (`WorkItem`) es opcional: es el camino automático y aporta el desglose dentro de la tarea.

```
Cliente › Proyecto Redmine › Tarea Redmine (UI/UX) › Issues GitHub (#45, #52…) › PRs
```

- **Dev**: rama → issue → campo "Redmine" → tarea. Automático. Sus repos pueden estar donde quieran.
- **Lo demás** (trabajo en `main`, un spike, una issue sin campo "Redmine", trabajo fuera de un repo, repos de otra organización de GitHub o de otro host (D28), perfiles que no usan GitHub): queda **"Sin tarea"** en «Horas» y la persona lo asigna a una tarea Redmine o a una issue.
- **Producto** (p. ej. Osiris, N repos → N clientes, D40): Forge no reparte. Quien define la tarea decide a qué cliente va enlazando cada issue a una tarea de uno u otro proyecto cliente.

No hay carpetas de trabajo, reglas de carpeta o de repo, productos ni claves de reparto: hay demasiadas casuísticas para resolverlas de forma global y predecible.

## Cadena de resolución

Dos partes independientes (D98):

```
Issue (análisis):      asignación manual o contexto activo hacia una issue ──► WorkItem
                       si no, rama ──► WorkItem
Tarea (contabilidad):  asignación manual / contexto activo ──► ChargeCode (o WorkItem ──► su ChargeCode)
                       si no, WorkItem de la issue ──► su ChargeCode ──► Project ──► Client
nada de lo anterior ──► "Sin tarea" en «Horas» (conserva la issue, si la hay)
```

## Algoritmo por consumo (`resolve(event)`)

0. **Día confirmado** (D70): si el uso está congelado (`attributions.frozen_at`), se conserva su imputación y no se evalúa nada más.

Después se resuelven **dos partes independientes** (D98).

**A. Issue (`workItemId`, análisis).** Gana la primera que da issue:

1. Asignación manual de ese consumo a una **issue**.
2. Contexto activo (`forge use`) hacia una **issue**, si el consumo cae en su ventana.
3. **Issue por rama**:
   a. `WorkItem` con rama vinculada oficialmente = `(repo, branch)`.
   b. Si no, número de issue al principio de la rama, con un prefijo opcional: `^(?:[\w.-]+/)?(\d+)[-_]` (`56-login`, `feat/152-exportar-csv`) → issue `repo#n` si existe. No se aplica a `release/*`.
4. Nada de lo anterior → sin issue.

**B. Tarea (`chargeCodeId`, contabilidad).** Gana la primera que da tarea:

1. **Asignación manual** de ese consumo (desde «Horas»): la tarea elegida, o la tarea de la issue elegida. Es la decisión más específica (D70).
2. **Contexto activo** (`forge use`, opcional, D5): si la persona fijó "ahora estoy con X" (tarea o issue) y el consumo cae en esa ventana temporal → esa tarea, o la de esa issue.
3. **Tarea de la issue** de la parte A (su campo "Redmine", D67).
4. Nada de lo anterior → **sin resolver** → "Sin tarea" en «Horas». Si hay issue sin tarea, «Horas» lo dice ("la issue #56 no tiene tarea Redmine", D67); si alguien rellena el campo, el recálculo lo resuelve solo (salvo días confirmados).

Una asignación manual o un `forge use` hacia una **tarea** solo cambian la parte B: la issue de la rama se conserva, para que el coste de la issue no se pierda (D98). La asignación manual guarda las dos partes por separado: asignar una tarea conserva la issue elegida a mano, y asignar una issue quita la tarea elegida a mano (D150).

Una tarea que no admite imputación (borrada, cerrada o de un proyecto archivado, D119, D147) no cuenta en ningún paso de B: se prueba el siguiente y, si ninguno da tarea, el uso queda «Sin tarea» (D150).

Resultado: `Attribution { usageEventId, status: resolved|unresolved, source: manual|active_context|work_item (de la tarea), chargeCodeId?, workItemId?, workItemSource: manual|active_context|branch?, frozenAt?, version }`. Un consumo resuelto tiene exactamente una tarea; el proyecto es el de la tarea. Sin repartos.

## Revisión diaria: «Horas» (D62)

Pantalla `/timesheet` en la SPA (diseño en `docs/design/visual-direction.md` § Horas). En el terminal, `forge timesheet [date]` muestra el resumen y abre la web (la TUI completa queda fuera del MVP, D69). Una por persona y día.

```
Jueves, 17 de diciembre. Sin confirmar.                             ‹  Hoy  ›

Tarea                                              Origen       Horas    Coste
Forge (Interno)       #4902 Diseño de la SPA       Issue #56    4 h 00   6,20 €
App de mantenimiento  #4797 Exportar órdenes       Issue #152   2 h 00   3,20 €
Sin tarea                                          Marca para asignar
 [ ] ~/Descargas          opencode, 14 llamadas                          0,85 €
 [ ] spike/mqtt-pruebas   Copilot CLI, 5 llamadas                        0,35 €

Te faltan 2 h 30 para tu jornada de 8 h 30.      [ Confirmar y enviar a Redmine ]
```

- **Una línea por tarea Redmine** (D71): los usos de sus issues y los asignados directamente a ella. Cada línea muestra horas sugeridas (§ Horas sugeridas), coste del día y, en la columna «Origen», de dónde viene: la issue (por su rama vinculada o por el número en el nombre de la rama), `forge use` (el contexto activo) o «A mano»; varias issues si las hay. No hay otras procedencias (`05` § algoritmo).
- **Sin tarea**: usos que no resolvió nada. Se agrupan **solo dentro del día** por repo y rama, por carpeta si no hay repo, o en el grupo «sin carpeta» si tampoco hay carpeta; se marcan y una asignación cubre uno o varios grupos enteros (la API admite también usos concretos). **Nada se recuerda para otros días.**
- **Deshacer** una asignación manual (D158): los usos vuelven a su rama, su contexto activo o a «Sin tarea». Solo con el día sin confirmar.
- **Asignar**: selector con búsqueda por número o título de **tareas Redmine** (de los proyectos de la persona) y de **issues GitHub** (Forge resuelve su tarea). Arriba, las tareas e issues que la persona usó en los últimos días; después, sus tareas abiertas asignadas en Redmine. Asignar a una issue sin campo "Redmine" no resuelve el uso: sigue «Sin tarea» y Forge dice por qué; se arregla asignándole una tarea (la issue se conserva, D98) o rellenando el campo.
- **Confirmar día**: exige la versión del día que vio la persona (si cambió, 409, D154) y que no quede nada "Sin tarea" (el botón se desactiva y el motivo es la cabecera «Sin tarea», en rojo); un día sin usos no se confirma. Fija horas, **congela la imputación** de los usos del día (D70) y envía a Redmine una entrada por tarea-día con la clave personal (D18). Sin clave Redmine configurada (o con la clave inválida), el día se confirma igual y las horas quedan pendientes de envío, con aviso; se envían solas al guardar la clave (y un cron horario reintenta las pendientes y las fallidas transitorias). Estados del envío de cada línea, en § Envío a Redmine.
- **Reabrir día** (mientras el mes esté abierto): descongela y recalcula; las líneas de las tareas que siguen conservan los minutos editados (D155). Reabrir no toca Redmine: lo enviado sigue allí hasta reconfirmar (D161); al reconfirmar, Forge corrige o borra en Redmine **solo sus propias entradas** (04 § Redmine, reconciliación).
- **Usos nuevos tras confirmar** (p. ej. un dispositivo que estaba sin red): se imputan y nacen congelados (D150), sin tocar las horas enviadas; el día muestra «Hay N usos nuevos desde que confirmaste.» y la persona decide si reabrir. Editar minutos, asignar o deshacer en un día confirmado exige reabrirlo (D155).
- **Concurrencia** (D154): las órdenes sobre un día van de una en una por persona-día; los lotes de imputación y confirmar/reabrir se ordenan con un bloqueo del día (compartido/exclusivo), así ningún uso queda sin congelar en un día confirmado.
- **Líneas** (D159): se guardan (`timesheet_lines`) y se rehacen con cada cambio de imputación del día abierto; un día confirmado no se rehace.
- **Recordatorio**: si algún día pasado del mes actual o del anterior, con el mes abierto, tiene actividad sin confirmar, sea laborable o no (no depende del calendario laboral, D108) → statusline/toast `◇ ayer sin confirmar`; en la SPA, el contador de «Horas» del menú y «Confirmar el jueves 17» en Tu trabajo. Las flechas, «Hoy» y el mes llevan a los días pasados.
- **Sin "saltar"**: un día sin confirmar sigue pendiente; al cerrar el mes, lo no imputado queda como "Sin imputar" (D50).

## Horas sugeridas (D34, D72)

- **Ventanas de actividad** por persona-día, **sin mirar el proyecto**: usos consecutivos con huecos ≤ 30 min forman una ventana. Duración = último uso − primer uso + 15 min (un uso aislado = 0,25 h). Una ventana que cruza la medianoche de Madrid se corta y cada día cuenta su trozo; la cola de 15 min del último uso cuenta en su día (D156).
- La duración de cada ventana se reparte entre las líneas del día **en proporción al número de usos** de cada una en esa ventana (los grupos «Sin tarea» cuentan como una línea más).
- El total del día se redondea al 0,25 h más cercano (mínimo 0,25 h si hay usos) y se reparte en cuartos por el **método del mayor resto**; una línea con usos tiene al menos 0,25 h aunque eso pase del total (D156). Así el total no supera el tiempo real de actividad salvo por el redondeo y ese mínimo.
- Son una **pista**, no un cronómetro: la persona edita las horas antes de confirmar.
- **Jornada del día**: «Te faltan X» / «Te pasas X» = jornada − (horas de las líneas de Forge + lo imputado en Redmine ese día que **no** es de Forge, es decir, sin las entradas que Forge creó o adoptó para esa persona y día (`time_entry_exports.external_id`), que ya son las líneas; F039). Aviso si la suma supera la jornada del día según el calendario laboral (D84, D108): 8,5 h de lunes a jueves y 7 h los viernes, salvo festivos (0 h) y días de jornada reducida (7 h: julio y agosto, semana del Pilar…). Igual para todos.
- Al confirmar: una `TimeEntry` por tarea-día → `POST /time_entries` con reconciliación (D70), sin actividad: Redmine pone su predeterminada (D87).

## Envío a Redmine (D160, D161, D162)

Confirmar deja, en su misma transacción, una fila `time_entry_exports` por línea en `pending` (horas = minutos de la línea) y pone a 0 h las filas de tareas sin línea. El job `timesheets.export` (uno a la vez por persona-día; lee filas y líneas al ejecutarse, no al encolar) lleva el día a Redmine:

| Situación | Acción | Estado |
|---|---|---|
| Fila sin id y sin entrada `[Forge]` de esa tarea ese día | `POST` | `sent` |
| Fila sin id y con entrada `[Forge]` de esa tarea (un `POST` anterior sin respuesta) | la adopta y `PUT` | `sent` |
| Fila con id, mismas horas y comentario | nada | `sent` |
| Fila con id y otras horas o comentario | `PUT` (404: la persona la borró → `POST`) | `sent` |
| Fila con 0 h (sin línea, o con una de 0 h) | `DELETE` de la suya o de la que adopte (404 cuenta como borrada) | `deleted` |
| Red, 5xx, 429 | — | `failed` transitorio: lo reintenta el cron horario |
| 403, 404 al crear, 422 (tarea cerrada…), tarea sin número | — | `failed` rechazado, con el mensaje de Redmine: espera a reconfirmar o a guardar una clave |
| 401 | se marca la clave inválida y se para | sigue `pending` |
| Sin clave o sin gestor configurado | nada | sigue `pending` |
| Día reabierto | nada | cada fila sigue como estaba |

Disparadores: confirmar (encola el día), guardar una clave (encola todos los días de la persona con filas `pending` o `failed`, también las rechazadas) y el cron horario `timesheets.exportPending` (los `pending` y los fallidos transitorios de todos). Reabrir no envía nada. La hoja del día muestra el estado del envío del día y de cada línea (`export`): con algo rechazado, «Redmine no aceptó parte de las horas»; si solo hay fallos transitorios, que el envío se está reintentando, sin rojo.

## Recálculo

- Asignar, deshacer y reabrir un día recalculan sus usos en la misma petición.
- Cambio del campo "Redmine" de una issue, rama vinculada, issue nueva o partida → job `attribution.recompute` con el **ámbito mínimo** (consumos de periodos abiertos afectados), **saltando los usos congelados** (D70). Ámbitos: issues (los usos que ya apuntan a ellas), partidas (las que cambian en Redmine o al archivar un proyecto, y las issues que apuntan a ellas), ramas recién vinculadas e issues nuevas de un repo (los usos en ramas que empiezan por alguno de sus números; uno por repo y pasada, D151).
- El barrido `attribution.resolve` imputa los usos nuevos (lista de cambios con su cursor, D143; también los tardíos de meses cerrados) y, como red de seguridad, vuelve a evaluar los sin resolver y sin congelar de los meses abiertos (D150). Un uso nuevo de un día ya confirmado nace congelado (D70).
- Las asignaciones manuales (paso 1 de cada parte) son **entradas** del cálculo, no ediciones del resultado → el recálculo las respeta y es determinista (ADR-08).
- `version` se incrementa cada vez que cambia la imputación del uso; `reporting` y comentarios de PR se refrescan.

## Atribución por llamada (D43)

Se resuelve **por consumo**, con la rama de ese momento. Da igual que sea una pregunta de 10 segundos o una sesión de 2 horas: cada uso va donde se hizo.

## Coste por PR (D37, D75, D83)

`ChangeRequest` agrega:
- los consumos cuyo `workItemId` está en sus issues de cierre, y
- los consumos en su rama head `(repo, branch)` **desde la creación de la rama** (webhook `create`, `catalog.branches`; si no se conoce, desde el primer uso en esa rama, D122) **hasta el merge o cierre**, salvo que la head sea una **rama de integración**. Si otra PR anterior usó la misma rama head, la ventana empieza en el merge o cierre de esa PR (un uso no cuenta en dos PRs). Una PR reabierta amplía su ventana hasta su último merge o cierre.

Cada uso cuenta una sola vez aunque entre por las dos vías.

### Ramas de integración (D75)

En una rama de integración trabaja todo el equipo (conflictos de una release, hotfixes, pruebas), y Forge no puede saber qué uso es de la PR. Por eso una PR cuya head es de integración (`develop → pre`, `pre → main`) solo suma lo de sus issues: sale corta, nunca inflada ni con uso duplicado de otras PRs. El gasto y su imputación a Redmine no cambian.

Una rama `(repo, branch)` es de integración si:
1. es la rama por defecto del repo (GitHub), o
2. se llama `main`, `master`, `develop` o `release/*` (red para repos con push directo), o
3. es **destino (`base`) de alguna PR** y **no pertenece a ninguna issue** (ni rama vinculada ni número inicial que resuelva a una issue, § algoritmo, parte A, paso 3).

No hay lista por repo ni pantalla. Una rama nueva (`pre`, `staging`) se aprende con la primera PR que la tiene como destino; una rama de feature con issue que recibe PRs encadenadas sigue siendo de feature. Solo cuentan PRs creadas tras instalar la GitHub App: **no se importa el historial**, que puede traer ramas encadenadas sin issue de antes de exigir issues.

Cuando una rama pasa a ser de integración (PR hacia un destino nuevo) o vuelve a ser de feature (se vincula a una issue), se recalcula el coste de las PRs con esa head y se actualiza su comentario.

Limitaciones aceptadas: el coste de las PRs de integración no incluye el trabajo hecho en su rama (p. ej. resolver sus conflictos) salvo que se impute a una de sus issues; una rama encadenada **sin issue** cuenta como de integración y su PR sale corta; una rama de integración cuyo nombre empiece por un número que coincide con una issue existente se tomaría por feature.

Desglose **por herramienta** (D83): sin nombres de personas.

Comentario (upsert, marcador `<!-- forge:pr-cost -->`, debounce 15 min y final al merge). El job `reporting.prComment` corre cada 15 min sobre las PRs abiertas y las cerradas o mergeadas en los últimos 35 días, salvo las creadas antes de `FORGE_LAUNCH_DATE`, que conservan su último comentario (D214), y solo edita si el cuerpo cambió (`pr_comments.body_hash`): así dos cambios en ese rato dan una sola edición, y los recálculos de imputación, valoración o ramas de integración llegan solos. Al mergearse una PR, catalog lo encola para esa PR (el comentario final). Una PR sin coste no se comenta, salvo para dejar a cero uno que ya existía. Si se pierde el id del comentario, se busca por el marcador entre los comentarios de bots antes de crear otro:

```
**Coste de IA de esta PR: 31,40 €**
Claude Code 24,50 €, opencode 6,90 €
Redmine #4821 Migrar autenticación a OIDC
1,8 veces lo normal de una Feature. [Ver en Forge]
```
Total, desglose por herramienta y tarea Redmine (D37). Si la PR lleva coste a varias tareas, una línea Redmine por tarea. La última línea (veces lo normal del coste: el de la PR frente a la mediana de su tipo, plantilla de `11-insights.md` § 8, D189) solo aparece si todas las issues de cierre son del mismo tipo, y solo con al menos 10 issues entregadas de ese tipo (D91) y enlaza a la ficha de la primera issue (con `FORGE_WEB_URL`; sin ella, sin enlace), donde están los modelos, las sesiones y el resto del detalle.
Euros visibles en repos privados e internos (D38). En los repos **públicos** no se comenta (D177). **Sin nombres de personas** (D59): el detalle por persona solo lo ven managers en Forge; en un equipo pequeño una herramienta que solo usa una persona puede delatarla, y se acepta (D79). El importe es el **coste** de los usos (D61, D81).

## Contexto para statusline / toast

`GET /v1/me/context?repo&branch&deviceId` devuelve la tarea resuelta (o `unresolved`), el gasto de hoy, el gasto del mes por suscripción (para `forge status`), los días sin confirmar y, desde el día 25, los días que faltan para la fecha objetivo de cierre (D50, D100). El daemon lo cachea por repo y rama (TTL 5 min) para que `forge statusline` responda en < 50 ms **sin red**.
