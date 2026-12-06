# 05 · Atribución (imputación automática + "Mi día")

Objetivo: que casi todo el gasto se impute **solo**, y que lo que quede se resuelva en un ritual diario de un minuto que, de paso, prepara las horas de Redmine (D62). Nadie tiene que ver reglas, bandejas ni carpetas raíz.

## Idea en una frase por perfil

- **Dev**: rama → issue → tarea Redmine → proyecto. Automático. Sus repos pueden estar donde quieran (no se le obliga a ninguna estructura).
- **PM / QA / trabajo sin repo**: trabaja dentro de su **carpeta de trabajo** `~/forge/projects/<client>/<project>/` (obligatoria, D62). La carpeta dice el proyecto. Automático.
- **Todos**: cada día confirman "Mi día" (proyecto → tarea → horas). Ahí se resuelve lo poco que no se imputó solo y se envían las horas a Redmine.

## Carpeta de trabajo (D62)

- Estructura **de dos niveles** dentro del centro Forge (D65): `~/forge/projects/<client>/<project>/` (lo que haya debajo, libre). `~/forge` es fijo en el home (Windows `%USERPROFILE%\forge`), no configurable: todos lo encuentran en el mismo sitio y el CLI no necesita preguntar.
- **WSL**: si en el mismo equipo hay Forge en Windows, `~/forge/projects` de la distro es un enlace a `/mnt/c/Users/<u>/forge/projects` (una sola carpeta real). Ambas rutas se normalizan igual.
- `forge setup` y `forge folders` **crean las carpetas** de los proyectos de la persona (preseleccionados según su pertenencia en Redmine, D68).
- Cada cliente y proyecto del catálogo tiene un **nombre de carpeta** (`folder_slug`, único; p. ej. `vw/picking`). Cliente interno: `internal/training`, `internal/rnd`… Producto (trabajo de producto sin cliente concreto, D40): `<product>/` en el primer nivel (p. ej. `osiris/`), que se reparte por su clave.
- **Normalización en el CLI**: si `cwd` está bajo `~/forge/projects`, `context.path` se envía como `@forge/projects/vw/picking/…`. Así el servidor reconoce la carpeta igual en cualquier máquina, sistema o raíz.
- Carpeta bajo la raíz que no coincide con el catálogo (`@forge/projects/vw/new`) → en "Mi día" se pregunta **una vez** "¿de qué proyecto es esta carpeta?"; la respuesta se guarda como regla personal y no se vuelve a preguntar.

## Cadena de resolución

```
rama ──► WorkItem (issue) ──► ChargeCode (tarea) ──► Project ──► Client
  │                                                     ▲
  └─ sin WorkItem con tarea ─► carpeta de trabajo ──────┤
                             └─► regla de carpeta ──────┤
                             └─► regla de repo ─────────┘ (Project o Product → reparto)
```

## Algoritmo por consumo (`resolve(event)`)

Se evalúa en orden; **gana la primera que produce proyecto** (precedencia D39: tarea > carpeta > repo):

1. **Contexto activo** (`forge use`, opcional, D5): si la persona fijó "ahora estoy con X" y el consumo cae en esa ventana temporal → ese destino.
2. **WorkItem por rama** (devs):
   a. `WorkItem` con rama vinculada oficialmente = `(repo, branch)`.
   b. Si no, número inicial en la rama (`^(\d+)[-_/]`) → issue `repo#n` si existe.
   c. WorkItem con tarea → split 100 % al proyecto de la tarea, con `chargeCodeId` y `workItemId`.
   d. WorkItem sin tarea → se guarda `workItemId` y se sigue con 3–5 para el proyecto; en "Mi día" aparece el aviso "esta issue no tiene tarea Redmine" (D48).
3. **Carpeta de trabajo**: `context.path` = `@forge/projects/<client>/<project>/…` → proyecto por `folder_slug` (o producto `@forge/projects/<product>/…` → reparto).
4. **Regla de carpeta** (personal; prefijo más largo): las creadas al responder "¿de qué proyecto es esta carpeta?" o al asignar un uso de fuera con "siempre esta carpeta".
5. **Regla de repo** (`context.repo` + subruta opcional; personal primero, luego global) → proyecto o producto.
6. **Asignación manual** de ese consumo concreto (desde "Mi día") → ese destino.
7. Nada de lo anterior → **sin proyecto** → aparece en "Mi día".

**Tarea** (si el paso que dio el proyecto no la dio): la que la persona confirme para ese proyecto ese día en "Mi día" (`timesheet_lines.charge_code_id`). Así la tarea de los PM sale del ritual diario, no de la carpeta.

**Destino**: `Project` (split 100 %) o `Product` (split según `AllocationKey` vigente en `occurredAt`, D40).

Resultado: `Attribution { usageEventId, status: resolved|unresolved, source: active_context|work_item|project_folder|folder_rule|repo_rule|manual, ruleId?, version, splits[] }`.

## "Mi día" (D62)

Pantalla `/timesheet` en la SPA. En el terminal, `forge timesheet [date]` muestra el resumen y abre la web (la TUI completa queda fuera del MVP, D69). Una por persona y día.

```
Mi día · martes 2 dic                                        Sin confirmar

VW › Picking                       3,0 h   5,30 €   Tarea: [#4521 UI/UX ▾]
Osiris › Cliente A                 1,25 h  1,10 €   Tarea: [#880 Soporte ▾]
⚠ Sin proyecto                     3 usos  0,40 €   [¿De qué proyecto? ▾]
       10:12  Claude Code · Escritorio      0,15 €
       16:40  Copilot VS Code · Descargas   0,25 €

                                   [ Confirmar día y enviar horas a Redmine ]
```

- **Líneas por proyecto**: horas sugeridas (ventanas de actividad, ver § Horas) + coste del día + tarea. Tarea sugerida, en este orden: la de la issue (devs), la confirmada el último día en ese proyecto, una de sus tareas asignadas en Redmine, la tarea por defecto del proyecto.
- **Sin proyecto**: usos que no resolvió nada (fuera de la carpeta de trabajo, repo sin regla, carpeta nueva). Se asignan por uso o por grupo (misma carpeta / misma sesión):
  - Carpeta nueva bajo `@forge/projects` → "¿de qué proyecto es esta carpeta?" → regla personal (una vez).
  - Repo sin regla → asignar crea una **regla de repo personal** (D68); el manager puede promoverla a global en el catálogo. Así nadie manda por error un repo de producto a un solo cliente para todo el equipo.
  - Fuera de todo (Escritorio, Descargas…) → asignación manual de esos usos; casilla opcional "siempre esta carpeta" → regla personal.
- **Confirmar día**: fija tareas y horas de ese día; las horas se envían a Redmine (con la clave personal, D18) y el gasto queda imputado. Un día confirmado se puede reabrir mientras el mes esté abierto.
- **Recordatorio**: si el día laborable anterior tiene actividad sin confirmar → statusline/toast `◇ ayer sin confirmar · forge timesheet`, banner en la SPA. Vista de semana para corregir días pasados.
- **Sin "saltar"**: un día sin confirmar sigue pendiente; al cerrar el mes, lo no imputado queda como "Sin imputar" (D50).

## Horas (D34, ajustado por D62)

- **Ventanas de actividad** por persona-día-proyecto: consumos consecutivos con huecos ≤ 30 min forman una ventana; redondeo a 0,25 h. Sirven solo para **sugerir** horas: es una pista, no un cronómetro.
- Aviso si la suma del día más lo ya imputado en Redmine supera la jornada de la persona (`persons.daily_hours`, por defecto 8).
- Al confirmar: una `TimeEntry` por proyecto-tarea-día → `POST /time_entries` (idempotente), con la actividad Redmine por defecto del proyecto. Línea sin tarea → tarea por defecto del proyecto; si no tiene, se pide antes de confirmar.

## Reglas (internas: nadie las gestiona como tales salvo el catálogo)

| Tipo | Condición | Ámbito | Se crea |
|---|---|---|---|
| carpeta de trabajo | `@forge/projects/<client>/<project>` | global (es el catálogo) | al dar de alta cliente/proyecto con su `folder_slug` |
| `path` | prefijo de ruta | personal | al responder "¿de qué proyecto es esta carpeta?" o "siempre esta carpeta" en "Mi día" |
| `repo` | repo canónico (+ subruta opcional) | personal o global | personal: al asignar un repo sin regla en "Mi día"; global: manager en catálogo (o promoviendo una personal) |
| `work_item` | — (no es regla: campo Redmine en GitHub Projects) | — | quien triagea la issue |

Conflicto entre dos reglas personales de la misma persona con igual condición → gana la última. La personal gana a la global. Dos reglas `repo` globales iguales → error de validación.

## Recálculo

- Cambio de catálogo, regla, campo Redmine de una issue o rama vinculada → job `attribution.recompute` con el **ámbito mínimo** (consumos de periodos abiertos afectados).
- Las asignaciones manuales (paso 6) y las tareas confirmadas en "Mi día" son **entradas** del cálculo, no ediciones del resultado → el recálculo las respeta y es determinista (ADR-08).
- `version` se incrementa en cada recálculo; `reporting` y comentarios de PR se refrescan.

## Atribución por llamada (D43)

Se resuelve **por consumo**, con la rama/ruta de ese momento. Da igual que sea una pregunta de 10 segundos o una sesión de 2 horas: cada uso va donde se hizo.

## Coste por PR (D37)

`ChangeRequest` agrega los consumos cuyo `workItemId` está en sus issues de cierre **o** cuyo `(repo, branch)` = rama head de la PR. Desglose por rol:
- Autor de la PR → **Desarrollo**.
- Personas con rol funcional `qa` → **QA**.
- Resto → **Revisión**.

Comentario (upsert, marcador `<!-- forge:pr-cost -->`, debounce 15 min y final al merge):

```
🤖 Forge · Coste IA de esta PR
Total 12,40 € (catálogo 14,10 €)
├ Desarrollo  9,10 € · Claude Code, opencode
├ QA          2,80 € · opencode
└ Revisión    0,50 € · Copilot CLI
Modelos: Sonnet 5.5 71 % · GLM-5.3 22 % · Haiku 7 %
Sesiones: 9 · Partida: VW › Picking › #4521 UI/UX
```
Euros visibles: repos internos (D38). **Sin nombres de personas** (D59): el detalle por persona solo lo ven managers en Forge. El importe es el **coste** de los usos (D61); el asiento sin consumir nunca va a una PR.

## Contexto para statusline / toast

`GET /v1/me/context?repo&branch&path` devuelve destino resuelto (o `unresolved`), gasto de hoy y si hay días sin confirmar. El daemon lo cachea por ruta (TTL 5 min) para que `forge statusline` responda en < 50 ms **sin red**.
