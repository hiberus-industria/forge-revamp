# 05 · Atribución (imputación automática + "Mi día")

Objetivo: que el gasto con rama se impute **solo**, y que lo demás se resuelva en un ritual diario de un minuto que, de paso, prepara las horas de Redmine (D62). No hay reglas que gestionar (D85).

## Destino único: una tarea Redmine (D85)

Toda imputación de gasto y horas va a **una tarea Redmine** (`ChargeCode`) de un proyecto, de cliente o interno (D78). El proyecto y el cliente salen de la tarea. La **issue GitHub** (`WorkItem`) es opcional: es el camino automático y aporta el desglose dentro de la tarea.

```
Cliente › Proyecto Redmine › Tarea Redmine (UI/UX) › Issues GitHub (#45, #52…) › PRs
```

- **Dev**: rama → issue → campo "Redmine" → tarea. Automático. Sus repos pueden estar donde quieran.
- **Lo demás** (trabajo en `main`, un spike, una issue sin campo "Redmine", trabajo fuera de un repo, perfiles que no usan GitHub): queda **"Sin tarea"** en "Mi día" y la persona lo asigna a una tarea Redmine o a una issue.
- **Producto** (p. ej. Osiris, N repos → N clientes, D40): Forge no reparte. Quien define la tarea decide a qué cliente va enlazando cada issue a una tarea de uno u otro proyecto cliente.

No hay carpetas de trabajo, reglas de carpeta o de repo, productos ni claves de reparto: hay demasiadas casuísticas para resolverlas de forma global y predecible.

## Cadena de resolución

```
rama ──► WorkItem (issue) ──► ChargeCode (tarea) ──► Project ──► Client
asignación manual / contexto activo ──► ChargeCode, o WorkItem ──► ChargeCode
nada de lo anterior ──► "Sin tarea" en "Mi día"
```

## Algoritmo por consumo (`resolve(event)`)

0. **Día confirmado** (D70): si el uso está congelado (`attributions.frozen_at`), se conserva su imputación y no se evalúa nada más.

Después se evalúa en orden; **gana la primera que produce tarea**:

1. **Asignación manual** de ese consumo concreto (desde "Mi día") → la tarea elegida, o la issue elegida y su tarea. Es la decisión más específica (D70).
2. **Contexto activo** (`forge use`, opcional, D5): si la persona fijó "ahora estoy con X" (tarea o issue) y el consumo cae en esa ventana temporal → ese destino.
3. **WorkItem por rama**:
   a. `WorkItem` con rama vinculada oficialmente = `(repo, branch)`.
   b. Si no, número inicial en la rama (`^(\d+)[-_/]`) → issue `repo#n` si existe.
   c. WorkItem con tarea → esa tarea, con `workItemId`.
   d. WorkItem sin tarea → **sin resolver**, pero se guarda `workItemId`: en "Mi día" aparece "la issue #56 no tiene tarea Redmine" (D67). Si alguien rellena el campo, el recálculo lo resuelve solo (salvo días confirmados).
4. Nada de lo anterior → **sin resolver** → "Sin tarea" en "Mi día".

Resultado: `Attribution { usageEventId, status: resolved|unresolved, source: manual|active_context|work_item, chargeCodeId?, workItemId?, frozenAt?, version }`. Un consumo resuelto tiene exactamente una tarea; el proyecto es el de la tarea. Sin repartos.

## "Mi día" (D62)

Pantalla `/timesheet` en la SPA. En el terminal, `forge timesheet [date]` muestra el resumen y abre la web (la TUI completa queda fuera del MVP, D69). Una por persona y día.

```
Mi día · martes 2 dic                                         Sin confirmar

VW › Picking · #4521 UI/UX           2,0 h   3,80 €   issues #56, #61
VW › Picking · #4533 Backend         1,0 h   1,50 €   issue #60
Osiris SM · #880 Soporte             0,5 h   0,40 €   asignado a mano
⚠ Sin tarea                          3 usos  0,60 €
   main de osiris-servidor     2 usos  0,45 €   [¿A qué tarea? ▾]
   ~/Descargas                 1 uso   0,15 €   [¿A qué tarea? ▾]

                                   [ Confirmar día y enviar horas a Redmine ]
```

- **Una línea por tarea Redmine** (D71): los usos de sus issues y los asignados directamente a ella. Cada línea muestra horas sugeridas (§ Horas), coste del día y, desplegada, el desglose por issue (más "sin issue" para lo asignado directamente).
- **Sin tarea**: usos que no resolvió nada. Se agrupan **solo dentro del día** por repo y rama, o por carpeta si no hay repo; una asignación cubre el grupo entero y también se puede asignar uso a uso. **Nada se recuerda para otros días.**
- **Asignar**: selector con búsqueda por número o título de **tareas Redmine** (de los proyectos de la persona) y de **issues GitHub** (Forge resuelve su tarea). Arriba, las tareas e issues que la persona usó en los últimos días; después, sus tareas abiertas asignadas en Redmine. Asignar a una issue sin campo "Redmine" no resuelve el uso: pide elegir la tarea o rellenar el campo.
- **Confirmar día**: exige que no quede nada "Sin tarea" (el botón dice cuántos faltan), fija horas, **congela la imputación** de los usos del día (D70) y envía a Redmine una entrada por tarea-día con la clave personal (D18). Sin clave Redmine configurada, el día se confirma igual y las horas quedan pendientes de envío, con aviso.
- **Reabrir día** (mientras el mes esté abierto): descongela y recalcula; al reconfirmar, Forge corrige o borra en Redmine **solo sus propias entradas** (04 § Redmine, reconciliación).
- **Usos nuevos tras confirmar** (p. ej. un dispositivo que estaba sin red): se imputan con normalidad pero no cambian las horas enviadas; el día muestra "N usos nuevos desde la confirmación" y la persona decide si reabrir.
- **Recordatorio**: si el día laborable anterior tiene actividad sin confirmar → statusline/toast `◇ ayer sin confirmar · forge timesheet`, banner en la SPA. Vista de semana para corregir días pasados.
- **Sin "saltar"**: un día sin confirmar sigue pendiente; al cerrar el mes, lo no imputado queda como "Sin imputar" (D50).

## Horas (D34, D72)

- **Ventanas de actividad** por persona-día, **sin mirar el proyecto**: usos consecutivos con huecos ≤ 30 min forman una ventana. Duración = último uso − primer uso + 15 min (un uso aislado = 0,25 h).
- La duración de cada ventana se reparte entre las líneas del día **en proporción al número de usos** de cada una en esa ventana.
- Redondeo por línea al 0,25 h más cercano, mínimo 0,25 h si la línea tiene usos. El total del día no supera el tiempo real de actividad (salvo redondeo).
- Son una **pista**, no un cronómetro: la persona edita las horas antes de confirmar.
- Aviso si la suma del día más lo ya imputado en Redmine supera la jornada del día (D84): 8,5 h de lunes a jueves, 7 h los viernes, igual para todos y fija en la configuración de `timesheets`.
- Al confirmar: una `TimeEntry` por tarea-día → `POST /time_entries` con reconciliación (D70), sin actividad: Redmine pone su predeterminada (D87).

## Recálculo

- Cambio del campo "Redmine" de una issue, rama vinculada o asignación manual → job `attribution.recompute` con el **ámbito mínimo** (consumos de periodos abiertos afectados), **saltando los usos congelados** (D70).
- Las asignaciones manuales (paso 1) son **entradas** del cálculo, no ediciones del resultado → el recálculo las respeta y es determinista (ADR-08).
- `version` se incrementa en cada recálculo; `reporting` y comentarios de PR se refrescan.

## Atribución por llamada (D43)

Se resuelve **por consumo**, con la rama de ese momento. Da igual que sea una pregunta de 10 segundos o una sesión de 2 horas: cada uso va donde se hizo.

## Coste por PR (D37, D75, D83)

`ChangeRequest` agrega:
- los consumos cuyo `workItemId` está en sus issues de cierre, y
- los consumos en su rama head `(repo, branch)` **desde la creación de la rama** (webhook `create`; si no se conoce, desde la creación de la PR) **hasta el merge o cierre**, salvo que la head sea una **rama de integración**.

Cada uso cuenta una sola vez aunque entre por las dos vías.

### Ramas de integración (D75)

En una rama de integración trabaja todo el equipo (conflictos de una release, hotfixes, pruebas), y Forge no puede saber qué uso es de la PR. Por eso una PR cuya head es de integración (`develop → pre`, `pre → main`) solo suma lo de sus issues: sale corta, nunca inflada ni con uso duplicado de otras PRs. El gasto y su imputación a Redmine no cambian.

Una rama `(repo, branch)` es de integración si:
1. es la rama por defecto del repo (GitHub), o
2. se llama `main`, `master`, `develop` o `release/*` (red para repos con push directo), o
3. es **destino (`base`) de alguna PR** y **no pertenece a ninguna issue** (ni rama vinculada ni número inicial que resuelva a una issue, § algoritmo paso 3).

No hay lista por repo ni pantalla. Una rama nueva (`pre`, `staging`) se aprende con la primera PR que la tiene como destino; una rama de feature con issue que recibe PRs encadenadas sigue siendo de feature. Solo cuentan PRs creadas tras instalar Forge: **no se importa el historial**, que puede traer ramas encadenadas sin issue de antes de exigir issues.

Cuando una rama pasa a ser de integración (PR hacia un destino nuevo) o deja de serlo (se vincula a una issue), se recalcula el coste de las PRs con esa head y se actualiza su comentario.

Limitaciones aceptadas: el coste de las PRs de integración no incluye el trabajo hecho en su rama (p. ej. resolver sus conflictos) salvo que se impute a una de sus issues; una rama encadenada **sin issue** cuenta como de integración y su PR sale corta; una rama de integración cuyo nombre empiece por un número que coincide con una issue existente se tomaría por feature.

Desglose **por herramienta** (D83): sin nombres de personas.

Comentario (upsert, marcador `<!-- forge:pr-cost -->`, debounce 15 min y final al merge):

```
🤖 Forge · Coste IA de esta PR
Total 12,40 € (catálogo 14,10 €)
├ Claude Code  7,30 €
├ opencode     4,60 €
└ Copilot CLI  0,50 €
Modelos: Sonnet 5.5 71 % · GLM-5.3 22 % · Haiku 7 %
Sesiones: 9 · Tarea: VW › Picking › #4521 UI/UX
Referencia: mediana de Feature 9,80 € · 4 días → ficha en Forge
```
La línea de referencia solo aparece con al menos 10 issues entregadas del mismo tipo (D91); enlaza a la ficha de la issue.
Euros visibles: repos internos (D38). **Sin nombres de personas** (D59): el detalle por persona solo lo ven managers en Forge; en un equipo pequeño una herramienta que solo usa una persona puede delatarla, y se acepta (D79). El importe es el **coste** de los usos (D61, D81).

## Contexto para statusline / toast

`GET /v1/me/context?repo&branch` devuelve la tarea resuelta (o `unresolved`), gasto de hoy y si hay días sin confirmar. El daemon lo cachea por repo y rama (TTL 5 min) para que `forge statusline` responda en < 50 ms **sin red**.
