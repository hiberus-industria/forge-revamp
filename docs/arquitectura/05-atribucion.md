# 05 · Atribución (imputación automática + bandeja)

Objetivo: que ≥ 95 % del gasto quede imputado sin intervención, y que lo restante se resuelva con pocos clics y **no vuelva a preguntarse** (D5, D22, D32).

## Cadena de resolución

```
rama ──► WorkItem (issue) ──► ChargeCode (partida) ──► Project ──► Client
  │                                                        ▲
  └── si no hay WorkItem con partida ──► regla de ruta ────┤
                                     └─► regla de repo ────┘ (Project o Product → reparto)
```

## Algoritmo por consumo (`resolve(event)`)

Se evalúa en orden; **gana la primera que produce destino** (precedencia D39: tarea > carpeta/subruta > repo):

1. **Contexto activo** (`forge use`, override opcional D5): si la persona fijó contexto en ese dispositivo y el consumo cae en su ventana temporal → ese destino.
2. **WorkItem por rama**:
   a. Buscar `WorkItem` con rama vinculada oficialmente = `(repo, branch)`.
   b. Si no, número inicial en la rama (`^(\d+)[-_/]`) → issue `repo#n` si existe.
   c. Si el WorkItem tiene `chargeCodeId` → split 100 % al `Project` de la partida, con `chargeCodeId` y `workItemId`.
   d. Si el WorkItem **no** tiene partida → se guarda `workItemId` y se continúa con 3–4 para obtener el proyecto; el grupo `workitem` aparece en bandeja con aviso "rellena el campo Redmine" (D48) **pero el consumo ya cuenta como imputado a proyecto**.
3. **Regla de ruta** (prefijo más largo de `context.path`, por persona primero y luego globales) → destino.
4. **Regla de repo** (`context.repo`, opcionalmente + subruta dentro del repo) → destino.
5. **Sin destino** → `unresolved` → bandeja.

**Destino** de una regla: `Project` (split 100 %) o `Product` (split según `AllocationKey` vigente en `occurredAt`, D40).

Resultado guardado: `Attribution { eventId, status: resolved|unresolved, source: active_context|work_item|path_rule|repo_rule|manual, ruleId?, version, splits[] }`.

## Reglas

| Tipo | Condición | Ámbito | Quién la crea |
|---|---|---|---|
| `path` | prefijo de ruta normalizada | personal (por defecto) o global | cualquiera, desde bandeja ("Recordar esta carpeta", D32) |
| `repo` | repo canónico (+ subruta opcional) | global | manager/PM, o cualquiera desde bandeja (queda como global si el repo no tiene regla) |
| `work_item` | — (no es regla: es el campo Redmine en GitHub Projects) | — | quien triagea la issue |

Conflictos: dos reglas del mismo tipo y misma especificidad → la personal gana a la global; empate entre globales = error de validación al crear.

## Bandeja

Los consumos `unresolved` se agrupan para asignar en bloque:

| Clave de grupo | Cuándo | Acción típica |
|---|---|---|
| `path` (carpeta raíz relativa a la raíz de trabajo, o carpeta de sesión) | sin repo | Asignar a proyecto + "Recordar esta carpeta" (marcado por defecto) |
| `repo+branch` | repo sin regla | Asignar a proyecto/producto + crear regla de repo |
| `workitem` (aviso) | issue sin partida | Abrir issue en GitHub o elegir partida (escribe el campo en Projects vía ACL) |
| `nocontext` | herramienta sin contexto (p. ej. VS Code si no da carpeta) | Asignar por sesión o por día |

Cada grupo muestra: nº sesiones, € (coste real provisional), rango de fechas, herramientas, títulos de sesión (solo si opt-in) y **sugerencia**.

### Sugerencias (sin IA, deterministas)

Puntuación simple, se muestra la mejor si supera umbral:
- Coincidencia difusa entre segmentos de la ruta/repo y nombres/alias de cliente y proyecto (normalizados sin acentos; trigramas).
- Proyectos con actividad reciente de la persona (últimos 14 días).
- Partidas Redmine asignadas a la persona.
- Lo que hicieron otros con el mismo repo.

Acciones: **aceptar sugerencia**, **asignar** (buscador), **regla** (crear y aplicar), **saltar**. "Aceptar todas las sugerencias" en SPA y TUI.

## Recálculo

- Al crear/modificar regla, asignar grupo, cambiar campo Redmine de una issue o vincular rama → job `attribution.recompute` con el **ámbito mínimo** (consumos de periodos abiertos que coinciden con la condición).
- Asignaciones manuales a nivel de grupo **se convierten en reglas o vínculos**, no en ediciones sueltas; así el recálculo es determinista.
- Excepción: asignación manual de consumos sin contexto (`nocontext`) → `source=manual`, se respeta en recálculos.
- `version` se incrementa en cada recálculo; `reporting` y comentarios de PR se refrescan.

## Atribución por llamada (D43)

Se resuelve **por consumo**, con la rama/ruta de ese momento. Una sesión larga que cambia de rama reparte su gasto sin intervención.

## Coste por PR (D37)

`ChangeRequest` agrega los consumos cuyo `workItemId` está en sus issues de cierre **o** cuyo `(repo, branch)` = rama head de la PR. Desglose por rol:
- Autor de la PR → **Desarrollo**.
- Personas con rol funcional `qa` → **QA**.
- Resto → **Revisión**.

Comentario (upsert, marcador `<!-- forge:pr-cost -->`, debounce 15 min y final al merge):

```
🤖 Forge · Coste IA de esta PR
Total 12,40 € (catálogo 14,10 €)
├ Desarrollo  9,10 € · ana (Claude Code, opencode)
├ QA          2,80 € · marta (opencode)
└ Revisión    0,50 € · luis (Copilot CLI)
Modelos: Sonnet 5.5 71 % · GLM-5.3 22 % · Haiku 7 %
Sesiones: 9 · Partida: VW › Picking › #4521 UI/UX
```
Euros visibles: repos internos (D38). El importe del comentario usa coste real provisional.

## Contexto para statusline / toast

`GET /v1/me/context?repo&branch&path` devuelve destino resuelto (o `unresolved`) + gasto de hoy de la persona. El daemon lo cachea por ruta (TTL 5 min) para que `forge statusline` responda en < 50 ms **sin red**.
