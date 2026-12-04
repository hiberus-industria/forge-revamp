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
| `PlanTemplate` | Plantilla de plan | Precio de asiento, unidades incluidas, precio de exceso, valor nominal por unidad, vigencia. | Copilot Ent: 39 $, 3.900 créditos |
| `PlanAssignment` | Asignación de plan | Persona + plantilla + vigencia + overrides (más unidades incluidas, exceso permitido). | Pepe: Copilot con 6.000 créditos |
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
| `AttributionRule` | Regla | Condición sobre `WorkContext` → destino. | carpeta `~/trabajo/acme` → Acme › MES |
| `Attribution` | Imputación | Resultado de resolver un consumo: destino(s) + origen + versión. | — |
| `AttributionSplit` | Reparto | Fracción de un consumo asignada a un proyecto (suma = 1). | Osiris 34/33/33 |
| `InboxGroup` | Grupo de bandeja | Consumos sin resolver agrupados por clave (carpeta, repo+rama, work item). | — |
| `Valuation` | Valoración | Unidades de plan, valor en plan, coste variable y catálogo de un consumo. | — |
| `SeatCharge` | Cargo de asiento | Coste de asiento de una persona-plan-mes. | — |
| `Period` | Periodo | Mes natural (Europe/Madrid). Estados `open` → `closed` (→ `open` por reapertura). | 2026-11 |
| `TimeSuggestion` | Propuesta de horas | Horas sugeridas por persona-día-partida a partir de ventanas de actividad. | — |
| `TimeEntry` | Imputación de horas | Propuesta confirmada y exportada. | `time_entry` Redmine |
| `ExternalRef` | Referencia externa | `(system, kind, externalId)` que vincula una entidad del dominio a un sistema externo. Opaca para el dominio. | `("redmine","issue","4521")` |

## Bounded contexts (módulos)

```
 identity ──► usage ──► attribution ──► valuation ──► reporting
                 │           ▲  ▲            ▲            ▲
                 │           │  │            │            │
              pricing ───────┘  catalog ─────┴── timesheets
```

| Módulo | Agregados | Responsabilidad | Publica (API del módulo) |
|---|---|---|---|
| `identity` | `Person` (con `Device[]`) | Alta automática al primer login, roles, dispositivos | `getPerson`, `requireRole` |
| `catalog` | `Client`, `Project`, `Product` (con `AllocationKey[]`), `ChargeCode`, `WorkItem`, `ChangeRequest`, `Repository` | Catálogo propio de imputación y vínculos con sistemas externos vía `ExternalRef` | consultas de catálogo, `findWorkItemByBranch` |
| `usage` | `UsageEvent` (inmutable), `Session` | Ingesta idempotente, resolución de `ModelRef` y `Subscription` | `eventsByIds`, `eventsInPeriod` |
| `pricing` | `Model` (alias), `PriceList` (versiones fechadas), `FxRate`, `PlanTemplate`, `PlanAssignment` | Fuentes de verdad fechadas para valorar | `priceAt(model, provider, date)`, `fxAt(date)`, `assignmentAt(person, subscription, date)` |
| `attribution` | `AttributionRule`, `Attribution` | Resolver destino de cada consumo, bandeja, recálculo | `attributionsFor(events)`, `inbox(person)` |
| `valuation` | `Valuation`, `SeatCharge`, `Period` | Valorar consumos, cargos de asiento, cierre/reapertura | `valuationsFor`, `closePeriod`, `isClosed` |
| `timesheets` | `TimeSuggestion`, `TimeEntry` | Ventanas de actividad → horas sugeridas; exportación | `weekSuggestions`, `confirm` |
| `reporting` | (read models) | Dashboards, informes, sugerencias de planes, coste por PR | consultas |

## Invariantes clave

1. **UsageEvent es inmutable** y se identifica por `eventId` determinista (hash de claves de origen). Reingesta = no-op.
2. **Un Project pertenece a exactamente un Client**. Los trabajos internos tienen cliente "Hiberus Industria 5.0" con proyectos `Interno`, `Formación`, `I+D`, `Preventa` (D44).
3. **AllocationKey suma 100 %** y sus proyectos pertenecen al `Product`. Las vigencias de un producto no se solapan.
4. **Attribution: Σ splits = 1** para un consumo resuelto. Un consumo sin resolver no tiene splits y está en bandeja.
5. **Proyecto obligatorio, partida opcional** (D35): un split siempre tiene `projectId`; `chargeCodeId` y `workItemId` son opcionales.
6. **ChargeCode pertenece a un Project**; si un WorkItem apunta a un ChargeCode, el proyecto del split es el del ChargeCode (la tarea manda, D40).
7. **Periodo cerrado = congelado**: no se recalculan imputaciones ni valoraciones con `occurredAt` en ese periodo; los cambios de reglas solo afectan a periodos abiertos. Reapertura solo `manager`, auditada.
8. **PlanAssignment** de una persona para una misma `Subscription` no se solapa en el tiempo.
9. **Valoración reproducible**: toda valoración referencia la versión de precio y el FX usados.
10. **Privacidad**: ningún agregado contiene texto de prompts, respuestas o código. `Session.title` solo existe si la persona activó el opt-in.

## Contrato canónico de ingesta: `UsageEvent v1`

Fuente de verdad: `contracts/usage-event.v1.schema.json` (JSON Schema 2020-12). Tipos Go y TS se **generan** de él. El daemon traduce cada fuente a este contrato (ACL de borde); el servidor nunca ve formatos de harness.

```jsonc
{
  "schema": "forge.usage.v1",
  "eventId": "sha256:…",              // hash(tool, sourceKey) — determinista
  "occurredAt": "2026-12-04T10:31:22.120Z",
  "deviceId": "dev_01J…",            // asignado en registro; la persona sale del JWT
  "tool": { "kind": "claude_code", "version": "2.1.336" },
  "session": { "externalId": "8f1c…", "title": null },   // title solo con opt-in
  "provider": { "raw": "anthropic" }, // proveedor tal como lo nombra la herramienta
  "model": { "raw": "claude-sonnet-5-5-20261015" },
  "tokens": { "input": 1200, "output": 830, "cacheRead": 54000,
              "cacheWrite5m": 0, "cacheWrite1h": 2100, "reasoning": 0 },
  "reported": { "costUsd": 0.0311, "credits": null, "nanoUnits": null },
  "context": {
    "repo": "github.com/hiberus-i50/vw-picking",   // null si no es repo git
    "branch": "56-cambiar-color-boton",
    "path": "~/trabajo/vw-picking/web",           // normalizada: ~ , separador '/', sin usuario
    "pathKind": "posix"                             // posix | windows | wsl
  },
  "durationMs": 4210,
  "estimated": false                  // true si la fuente no da tokens exactos
}
```

Notas:

- **Semántica de `tokens`**: `input` = tokens de entrada **no cacheados** (excluye `cacheRead` y `cacheWrite*`), como Anthropic. Las ACL cuyas fuentes incluyen la caché en el input (p. ej. Copilot CLI) restan antes de emitir.
- `tokens` siempre presente (ceros si la fuente no los da, con `estimated: true` y `reported` relleno).
- La **Subscription** no viaja en el evento: el servidor la resuelve con `(tool.kind, provider.raw)` → `channel_mappings` (configurable sin redeploy del CLI). Ej.: `(opencode, "litellm")` → LiteLLM/TensorX; `(opencode, "github-copilot")` → Copilot.
- El **ModelRef** canónico lo resuelve `pricing` con alias (`model_aliases`), creando alias pendientes de confirmar si no hay coincidencia (D29, mapeo confirmable en SPA).

## Eventos internos (jobs pg-boss)

| Job | Emisor | Consumidor | Efecto |
|---|---|---|---|
| `attribution.resolve` | usage (tras ingesta) | attribution | Resolver consumos nuevos |
| `attribution.recompute` | catalog/attribution (regla, asignación, work item ↔ partida cambia) | attribution | Recalcular ámbito afectado en periodos abiertos |
| `valuation.value` | usage / pricing (alias confirmado, precio nuevo) | valuation | Valorar o revalorar consumos de periodos abiertos |
| `valuation.seats` | diario + cierre | valuation | Recalcular cargos de asiento del mes |
| `pricing.snapshot` | cron diario | pricing | Snapshot models.dev + FX BCE |
| `catalog.syncRedmine` / `catalog.syncGithub` | cron + webhooks | catalog | Refrescar partidas / work items / ramas |
| `reporting.prComment` | attribution/valuation (cambio en PR) | reporting | Upsert comentario de coste en PR (debounce 15 min) |
| `valuation.closePeriod` | manager | valuation | Congelar periodo |
