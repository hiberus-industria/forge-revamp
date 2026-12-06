# 03 · Dominio

El dominio de Forge habla de **consumo de IA, trabajo e imputación**, no de herramientas. Redmine, GitHub, Copilot o Claude son *proveedores de datos* que se traducen a este lenguaje en las ACL (ver `04-acl.md`).

## Lenguaje ubicuo

| Término (código) | Español (UI/docs) | Definición | Ejemplo externo (solo en ACL) |
|---|---|---|---|
| `Person` | Persona | Miembro del equipo. Identidad = sujeto Keycloak. | usuario Keycloak |
| `FunctionalRole` | Rol funcional | `pm` · `qa` · `dev` · `manager`. Determina el rol en el desglose de PR. | — |
| `Device` | Dispositivo | Instalación del daemon vinculada a una persona (cada distro WSL es uno). | — |
| `Tool` | Herramienta IA | Harness que origina el uso. Valor de catálogo (`claude_code`, `opencode`…), sin lógica específica en dominio. | Claude Code |
| `Subscription` | Suscripción | Forma en que Hiberus paga el uso. Tiene un `BillingModel`. | Copilot Enterprise |
| `BillingModel` | Modelo de cobro | `credit_pool` (asiento con créditos incluidos + exceso) · `seat_plus_metered` (asiento + uso medido) · `metered` (solo uso). | — |
| `PlanTemplate` | Plantilla de plan | Precio de asiento, unidades incluidas, precio de exceso, valor nominal por unidad, vigencia. | Copilot: 19 $, 1.900 créditos |
| `PlanAssignment` | Asignación de plan | Persona + plantilla + vigencia por meses completos (D74). Sin overrides: otra cuota = otra plantilla (D77). | Pepe: plantilla "Copilot 39" desde 2026-12 |
| `UsageEvent` | Consumo | Una llamada a un modelo (o la unidad mínima que reporte la herramienta). Inmutable. | línea `assistant` de JSONL |
| `TokenUsage` | Tokens | VO: input, output, cacheRead, cacheWrite5m, cacheWrite1h, reasoning. | `message.usage` |
| `ReportedUsage` | Coste reportado | VO opcional: lo que dijo la herramienta (USD, créditos). Se guarda tal cual. | `nano_aiu`, `cost` |
| `ModelRef` | Modelo | Identificador canónico `vendor/model` (p. ej. `anthropic/claude-sonnet-5.5`). | `claude-sonnet-5-5-20261015` |
| `Session` | Sesión | Agrupación de consumos de una herramienta en un dispositivo. Título opt-in. | sesión opencode |
| `WorkContext` | Contexto de trabajo | VO: repositorio canónico, rama, ruta normalizada, pista de work item. | `cwd`, `gitBranch` |
| `Client` | Cliente | Destinatario final del gasto. | San Miguel |
| `Project` | Proyecto | Unidad de imputación de un cliente (o interno). Siempre pertenece a un cliente. | VW › Picking |
| `Product` | Producto | Agrupa proyectos de varios clientes que comparten repos; tiene clave de reparto. | Osiris |
| `AllocationKey` | Clave de reparto | Porcentajes por proyecto con vigencia, para trabajo de producto sin cliente concreto. | 34/33/33 |
| `ChargeCode` | Partida | Saco de imputación de horas de un proyecto. | tarea Redmine "UI/UX" |
| `WorkItem` | Unidad de trabajo | Trabajo granular; puede apuntar a una partida. | issue GitHub #56 |
| `ChangeRequest` | Cambio | Propuesta de cambio de código ligada a work items y ramas. | PR #88 |
| `Repository` | Repositorio | Identificador canónico `host/owner/name`. | `github.com/org/osiris-servidor` |
| `ProjectFolder` | Carpeta de trabajo | Carpeta obligatoria `~/forge/projects/<client>/<project>/` para el trabajo sin repo; su nombre identifica el proyecto (D62). | `~/forge/projects/vw/picking` |
| `AttributionRule` | Regla | Condición sobre `WorkContext` → destino. Interna: se crea sola desde "Mi día" o el catálogo. | repo `github.com/org/osiris` → Osiris |
| `Attribution` | Imputación | Resultado de resolver un consumo: destino(s) + origen + versión. | — |
| `AttributionSplit` | Reparto | Fracción de un consumo asignada a un proyecto (suma = 1). | Osiris 34/33/33 |
| `Valuation` | Valoración | Unidades de plan, coste y catálogo de un consumo. | — |
| `SeatCharge` | Cargo de asiento | Asiento de una persona-plan-mes y la parte **sin consumir** (coste del área, proyecto Licencias, D61). | — |
| `Period` | Periodo | Mes natural (Europe/Madrid). Estados `open` → `closed` (→ `open` por reapertura). | 2026-11 |
| `DailyTimesheet` | Mi día | Revisión diaria de una persona: líneas por proyecto y tarea con horas sugeridas y coste; al confirmar fija tareas y horas y congela la imputación del día (D62, D70, D71). | — |
| `TimeEntry` | Imputación de horas | Horas de un proyecto-tarea-día confirmado, exportadas (D71). | `time_entry` Redmine |
| `ExternalRef` | Referencia externa | `(system, kind, externalId)` que vincula una entidad del dominio a un sistema externo. Opaca para el dominio. | `("redmine","issue","4521")` |

## Bounded contexts (módulos)

Dependencias (solo hacia la API pública del otro módulo, sin ciclos):

```
identity     ← lo usan todos (persona, roles)
pricing      → identity
catalog      → identity
usage        → identity, pricing (Subscription vía channel_mappings)
attribution  → usage, catalog
valuation    → usage, pricing, attribution
timesheets   → attribution (lee usos imputados; registra el día confirmado con confirmDay/reopenDay), valuation, catalog
reporting    → todos (solo lectura)
```

| Módulo | Agregados | Responsabilidad | Publica (API del módulo) |
|---|---|---|---|
| `identity` | `Person` (con `Device[]`) | Alta automática al primer login, roles, dispositivos | `getPerson`, `requireRole` |
| `catalog` | `Client`, `Project`, `Product` (con `AllocationKey[]`), `ChargeCode`, `WorkItem`, `ChangeRequest`, `Repository` | Catálogo propio de imputación y vínculos con sistemas externos vía `ExternalRef` | consultas de catálogo, `findWorkItemByBranch` |
| `usage` | `UsageEvent` (inmutable), `Session` | Ingesta idempotente, resolución de `Subscription` (`channel_mappings`); el `ModelRef` lo resuelve `pricing` | `eventsByIds`, `eventsInPeriod` |
| `pricing` | `Model` (alias), `PriceList` (versiones fechadas), `FxRate`, `PlanTemplate`, `PlanAssignment` | Fuentes de verdad fechadas para valorar | `priceAt(model, provider, date)`, `fxAt(date)`, `assignmentAt(person, subscription, date)` |
| `attribution` | `AttributionRule`, `Attribution` | Resolver destino de cada consumo, asignaciones manuales, recálculo, congelado de días confirmados (D70) | `attributionsFor(events)`, `unresolvedFor(person, day)`, `confirmDay(person, day, tasks)`, `reopenDay(person, day)` |
| `valuation` | `Valuation`, `SeatCharge`, `Period` | Valorar consumos, cargos de asiento, cierre/reapertura | `valuationsFor`, `closePeriod`, `isClosed` |
| `timesheets` | `DailyTimesheet`, `TimeEntry` | "Mi día": ventanas de actividad → horas sugeridas, líneas por proyecto-tarea, confirmación (la registra en `attribution`) y exportación a Redmine | `timesheetFor(person, day)`, `confirmTimesheet`, `reopenTimesheet` |
| `reporting` | (read models) | Dashboards, informes, sugerencias de planes, coste por PR | consultas |

## Invariantes clave

1. **UsageEvent es inmutable** y se identifica por `eventId` determinista (hash de claves de origen). Reingesta = no-op, salvo corrección de recolector: mismo `eventId` con `parserRev` mayor en periodo abierto sustituye las medidas (auditado, D56).
2. **Un Project pertenece a exactamente un Client**. Los trabajos internos tienen cliente "Hiberus Industria 5.0" con proyectos `Interno`, `Formación`, `I+D`, `Preventa` (D78) y `Licencias` (de sistema: asiento sin consumir, sin carpeta, no asignable; D61, D78).
3. **AllocationKey suma 100 %** y sus proyectos pertenecen al `Product`. Las vigencias de un producto no se solapan.
4. **Attribution: Σ splits = 1** para un consumo resuelto. Un consumo sin resolver no tiene splits y aparece en "Mi día" como "Sin proyecto".
5. **Proyecto obligatorio, partida opcional** (D35): un split siempre tiene `projectId`; `chargeCodeId` y `workItemId` son opcionales.
6. **ChargeCode pertenece a un Project**; si un WorkItem apunta a un ChargeCode, el proyecto del split es el del ChargeCode (la tarea manda, D40).
7. **Periodo cerrado = congelado**: su snapshot no cambia; los cambios de reglas y precios solo afectan a periodos abiertos. Los consumos que llegan tarde a un periodo cerrado sí se imputan y valoran, y su diferencia se reporta como ajuste en el siguiente cierre (D55). Reapertura solo `manager`, auditada.
8. **PlanAssignment** de una persona para una misma `Subscription` no se solapa en el tiempo y va por meses completos (D74).
9. **Valoración reproducible**: toda valoración referencia la versión de precio y el FX usados.
10. **Privacidad**: ningún agregado contiene texto de prompts, respuestas o código. `Session.title` queda reservado (títulos opt-in fuera del MVP, D80).
11. **Día confirmado = imputación congelada** (D70): los usos de un día confirmado no cambian de destino hasta que se reabre el día.

## Contrato canónico de ingesta: `UsageEvent v1`

Fuente de verdad: `contracts/usage-event.v1.schema.json` (JSON Schema 2020-12). Tipos Go y TS se **generan** de él. El daemon traduce cada fuente a este contrato (ACL de borde); el servidor nunca ve formatos de harness.

```jsonc
{
  "schema": "forge.usage.v1",
  "eventId": "sha256:…",              // hash(tool, sourceKey) — determinista
  "occurredAt": "2026-12-04T10:31:22.120Z",
  "deviceId": "dev_01J…",            // asignado en registro; la persona sale del JWT y el dispositivo debe ser suyo (si no, 403)
  "tool": { "kind": "claude_code", "version": "2.1.336" },
  "parserRev": 1,                     // revisión del recolector (D56)
  "session": { "externalId": "8f1c…", "title": null },   // title: reservado (opt-in fuera del MVP)
  "provider": { "raw": "anthropic" }, // proveedor tal como lo nombra la herramienta
  "model": { "raw": "claude-sonnet-5-5-20261015" },
  "tokens": { "input": 1200, "output": 830, "cacheRead": 54000,
              "cacheWrite5m": 0, "cacheWrite1h": 2100, "reasoning": 0 },
  "speed": "standard",               // standard | fast (fast mode se factura más caro, D57)
  "reported": { "costUsd": 0.0311, "credits": null },   // el recolector convierte unidades propias (p. ej. nano AIU) a créditos
  "context": {
    "repo": "github.com/hiberus-i50/vw-picking",   // null si no es repo git
    "branch": "56-cambiar-color-boton",
    "path": "@forge/projects/vw/picking/web",            // bajo ~/forge/projects → @forge/projects/…; si no, ~ , separador '/', sin usuario
    "pathKind": "posix"                             // posix | windows | wsl
  },
  "durationMs": 4210,
  "estimated": false                  // true si la fuente no da tokens exactos
}
```

Notas:

- `tool.kind` es una cadena (`^[a-z][a-z0-9_]*$`), no un enum: añadir un harness no cambia el contrato.
- **Semántica de `tokens`**: `input` = tokens de entrada **no cacheados** (excluye `cacheRead` y `cacheWrite*`), como Anthropic. Las ACL cuyas fuentes incluyen la caché en el input (p. ej. Copilot CLI) restan antes de emitir.
- `tokens` siempre presente (ceros si la fuente no los da, con `estimated: true` y `reported` relleno).
- **Solo canales que paga Hiberus** (D58): el CLI descarta en local los consumos de canales `(tool.kind, provider.raw)` que no estén en la lista que publica el servidor; solo envía un contador por canal descartado en el heartbeat.
- La **Subscription** no viaja en el evento: el servidor la resuelve con `(tool.kind, provider.raw)` → `channel_mappings` (configurable sin redeploy del CLI). Ej.: `(opencode, "litellm")` → LiteLLM/TensorX; `(opencode, "github-copilot")` → Copilot.
- El **ModelRef** canónico lo resuelve `pricing` con alias (`model_aliases`), creando alias pendientes de confirmar si no hay coincidencia (D29, mapeo confirmable en SPA).

## Eventos internos (jobs pg-boss)

| Job | Emisor | Consumidor | Efecto |
|---|---|---|---|
| `attribution.resolve` | usage (tras ingesta) | attribution | Resolver consumos nuevos |
| `attribution.recompute` | catalog/attribution (regla, asignación, work item ↔ partida cambia) | attribution | Recalcular ámbito afectado en periodos abiertos, sin tocar días confirmados (D70) |
| `valuation.value` | usage / pricing (alias confirmado, precio nuevo) | valuation | Valorar o revalorar consumos de periodos abiertos |
| `valuation.overage` | valuation (consumo nuevo de un mes abierto) | valuation | Recalcular el exceso de esa persona-suscripción-mes (debounce, D54) |
| `valuation.seats` | diario + cierre | valuation | Recalcular cargos de asiento del mes |
| `pricing.snapshot` | cron diario | pricing | Snapshot models.dev + FX BCE |
| `catalog.syncRedmine` / `catalog.syncGithub` | cron + webhooks | catalog | Refrescar partidas / work items / ramas |
| `reporting.prComment` | attribution/valuation (cambio en PR) | reporting | Upsert comentario de coste en PR (debounce 15 min) |
| `valuation.closePeriod` | manager | valuation | Congelar periodo |
| `timesheets.export` | timesheets (confirmar/reabrir día) | timesheets | Crear, corregir o borrar entradas `[Forge]` en Redmine, con reintentos y reconciliación (D70) |
| `reporting.refresh` | cron 5 min + cierre | reporting | Refrescar vistas materializadas |
