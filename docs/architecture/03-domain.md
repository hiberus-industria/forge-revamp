# 03 · Dominio

El dominio de Forge habla de **consumo de IA, trabajo e imputación**, no de herramientas. Redmine, GitHub, Copilot o Claude son *proveedores de datos* que se traducen a este lenguaje en las ACL (ver `04-acl.md`).

## Lenguaje ubicuo

| Término (código) | Español (UI/docs) | Definición | Ejemplo externo (solo en ACL) |
|---|---|---|---|
| `Person` | Persona | Miembro del equipo. Identidad = sujeto Keycloak. | usuario Keycloak |
| `Device` | Dispositivo | Instalación del daemon vinculada a una persona (cada distro WSL es uno). | — |
| `Tool` | Herramienta IA | Harness que origina el uso. Cadena validada por patrón (`claude_code`, `opencode`…), no un enum; sin lógica específica en dominio. | Claude Code |
| `Subscription` | Suscripción | Vía por la que se paga el uso de modelos; casi siempre la paga Hiberus (`paid_by_company`, D213). Tiene una unidad: `credits` (con precio por crédito fechado) o `usd` (medidos) (D81). | Copilot (1 crédito = 0,01 $) |
| `UnitPrice` | Precio por unidad | Precio en USD de un crédito de una suscripción, con vigencia. | 0,01 $ desde 2026-06-01 |
| `UsageEvent` | Consumo | Una llamada a un modelo (o la unidad mínima que reporte la herramienta). Inmutable. | evento `api_request` de Claude Code |
| `TokenUsage` | Tokens | VO: input, output, cacheRead, cacheWrite5m, cacheWrite1h, reasoning. | `gen_ai.usage.*` |
| `ReportedUsage` | Coste reportado | VO opcional: lo que dijo la herramienta (USD, créditos). Se guarda tal cual. | `nano_aiu`, `cost` |
| `ModelRef` | Modelo | Identificador canónico `vendor/model` (p. ej. `anthropic/claude-sonnet-5.5`). | `claude-sonnet-5-5-20261015` |
| `Session` | Sesión | Agrupación de consumos de una herramienta en un dispositivo. Título opt-in. | sesión opencode |
| `WorkContext` | Contexto de trabajo | VO: repositorio canónico, rama, ruta normalizada, pista de work item. | `cwd` y git local |
| `Client` | Cliente | Destinatario final del gasto. | San Miguel |
| `Project` | Proyecto | Proyecto de un cliente (o interno). Siempre pertenece a un cliente. | VW › Picking |
| `ChargeCode` | Partida | Saco de imputación de gasto y horas de un proyecto. **Destino de toda imputación** (D85). | tarea Redmine "UI/UX" |
| `WorkItem` | Unidad de trabajo | Trabajo granular; puede apuntar a una partida. Es la **unidad de análisis** (D88): tiene tipo, etiquetas, estado y reaperturas. | issue GitHub #56 (tipo Bug) |
| — | Issue entregada | Work item cerrado como completado tras el despliegue de Forge y con al menos un uso; pertenece al periodo de su cierre (D99). No es un campo: lo decide quien lee (D179). Base de las medianas por tipo. | issue cerrada con `state_reason = completed` |
| `ChangeRequest` | Cambio | Propuesta de cambio de código ligada a work items y ramas. Guarda sus **señales de resultado** (D90): tamaño, etapas, revisiones y CI. | PR #88 |
| `ReviewRound` | Ronda de revisión | Commit distinto de un cambio revisado por al menos una persona (los bots no cuentan). | 2 rondas en PR #88 |
| `Initiator` | Origen de la llamada | VO del consumo: `agent`, `subagent` o `compaction` (D89). | `github.copilot.initiator` |
| `WorkUnitSheet` | Ficha de la issue | Read model: coste, sesiones, forma de trabajar y resultado de un work item, con la mediana de su tipo (D91). | — |
| `Observation` | Nota de la semana | Resultado de una de las tres reglas que dan nota (R1, R2 y R4 de `11-insights.md`, D106) sobre los usos de una semana (de la persona en Tu trabajo y en «Mías»; de todos en «Todo el equipo» y en la ficha, D186), ligado a la issue (o la sesión) que lo produce; se lee tras un icono en la fila de esa issue en Tu trabajo e Issues, y entera en su ficha (D91, D208). | «2 sesiones por encima del 70 % de contexto, hasta el 88 %. Ahí se fue el 44 % del coste.» |
| `Repository` | Repositorio | Identificador canónico `host/owner/name`. | `github.com/org/osiris-servidor` |
| `IntegrationBranch` | Rama de integración | Rama compartida (por defecto del repo, nombre típico o destino de PRs sin issue) que nunca suma uso por rama a una PR (D75). Se deduce, no se configura. | `develop`, `pre` |
| `ManualAssignment` | Asignación manual | Decisión de la persona en «Horas» sobre consumos de un día sin confirmar: una partida, un work item o los dos (cada parte por separado, D150). | — |
| `Attribution` | Imputación | Resultado de resolver un consumo en dos partes independientes (D98): la partida (contabilidad) y el work item (análisis), cada una con su origen, + versión. | — |
| `Valuation` | Valoración | Unidades, coste y tarifa API de un consumo. | — |
| `Period` | Periodo | Mes natural (Europe/Madrid). Estados `open` → `closed` (→ `open` por reapertura). | 2026-11 |
| `DailyTimesheet` | Día (pantalla «Horas») | Revisión diaria de una persona: una línea por partida con horas sugeridas y coste, más lo "sin tarea"; al confirmar fija horas y congela la imputación del día (D62, D70, D71). | — |
| `TimeEntry` | Imputación de horas | Horas de una partida en un día confirmado, exportadas (D71). | `time_entry` Redmine |
| `ExternalRef` | Referencia externa | `(system, kind, externalId)` que vincula una entidad del dominio a un sistema externo. Opaca para el dominio. | `("redmine","issue","4521")` |

## Bounded contexts (módulos)

Dependencias (solo hacia la API pública del otro módulo, sin ciclos):

```
identity     ← lo usan todos (persona, permisos)
periods      → identity (estado abierto/cerrado de cada mes, D115)
pricing      → identity, periods
catalog      → identity
usage        → identity, pricing (Subscription vía channel_mappings)
attribution  → usage, catalog, periods
valuation    → usage, pricing, attribution, periods
timesheets   → usage, attribution (lee usos imputados; registra el día confirmado con confirmDay/reopenDay), valuation, catalog, periods
reporting    → todos (solo lectura; escribe solo su tabla pr_comments, D116)
distribution → ninguno (releases del CLI, D134)
```

| Módulo | Agregados | Responsabilidad | Publica (API del módulo) |
|---|---|---|---|
| `identity` | `Person` (con `Device[]`) | Alta automática al primer login, permisos (roles de Keycloak), dispositivos | `authenticate`, `devices`, `menuCounters`, `onboarding`, `trackerKeys`, `personExists`; fija el usuario de Redmine al guardar la clave (D116) |
| `catalog` | `Client`, `Project`, `ChargeCode`, `WorkItem`, `ChangeRequest`, `Repository` | Catálogo propio de imputación y vínculos con sistemas externos vía `ExternalRef` | `CatalogLookups` (`workItemsByLinkedBranch`, `workItemsByNumber`…), `CatalogDirectory` (`trackerHours`…, D116); los repos solo nacen de la App (D153) |
| `usage` | `UsageEvent` (inmutable), `Session` | Ingesta idempotente; guarda solo lo observado. Canales que Forge registra (`channel_mappings`, D58) | `changedAfter(cursor)` (lista de cambios, D143), `byIds`, `inPeriod`, `subscriptionFor(tool, provider)`, `channelsFingerprint` |
| `pricing` | `Model` (alias), `PriceList` (versiones fechadas), `FxRate`, `Subscription` (con `UnitPrice[]`) | Fuentes de verdad fechadas para valorar | `resolveModel`, `priceAt(model, provider, date)`, `publishedFxAt(date)` (D141), `unitPriceAt(subscription, date)`, `fingerprint` (D143) |
| `attribution` | `Attribution`, `ManualAssignment`, `ActiveContext` | Resolver la partida de cada consumo, asignaciones manuales, recálculo, congelado de días confirmados (D70) | `attributionsFor(events)`, `resolveNow`, `assign(events, target)`, `unassign(events)`, `confirmDay(person, day)`, `reopenDay(person, day)`, `setActiveContext(person, target, until?)` (el nuevo cierra el anterior), `clearActiveContext(person)` |
| `periods` | `Period` | Estado de cada mes (`open`/`closed`) y versión de su snapshot; sin otra lógica (D115) | `isClosed(period)`, `closedPeriods`, `states`, `guard`, `lockForClose`, `markClosed`, `markReopened` |
| `valuation` | `Valuation` | Valorar consumos (barrido con su cursor y sus pendientes por motivo, D143, D144), cierre/reapertura (snapshot y ajustes; el estado lo marca en `periods`) | coste por uso (`EventCosts`), `countByAlias` (Catálogo), cierre de mes (`PeriodClose`: `list`, `checklist`, `close`, `reopen`) |
| `timesheets` | `DailyTimesheet`, `TimeEntry` | «Horas»: ventanas de actividad → horas sugeridas, líneas por partida, confirmación (la registra en `attribution`) y exportación a Redmine | `refreshDays`, `unconfirmedDays`, `pendingDays`, `currentTarget`, `exportDay`, `pendingExports`, `hasSentEntries`, `lastSentAt`; confirmar y reabrir, por la API |
| `shared/audit` | — | Registro de auditoría único, de solo añadir (`audit_log`, D116) | `audit.record(actor, action, entity, payload)` |
| `shared/sweeps` | — | Última pasada de cada job periódico (`sweep_runs`) | `started`, `succeeded`, `failed`, `lastConfigHash`, `lastSucceededAt` |
| `shared/kernel` | `WorkCalendar` (valor) | Jornada de cada día (D84, D108): `hoursOn(day)`, `isWorkingDay(day)`, `nthWorkingDay(month, n)`. Se construye en `main/` con los YAML de `server/config/work-calendar/`; lo usan `timesheets` (aviso de jornada, días de Cierre de mes), `valuation` (fecha objetivo de cierre, D100), `reporting` (laborables de Tu gasto y su previsión, D145) e `identity` (dispositivos sin conexión, D172). Un año sin fichero usa la regla general del último, sin festivos (aviso en el log al arrancar) | — |
| `reporting` | (read models) | Dashboards (Tu trabajo, Proyectos, Equipo), lista de issues, ficha de la issue (`WorkUnitSheet`), notas de la semana (reglas fijas, D91), informes y coste por PR | consultas |
| `distribution` | — | Releases del CLI e instaladores: proxy de las GitHub Releases, con firma y SHA-256 verificados (D131, D134) | rutas públicas |

## Invariantes clave

1. **UsageEvent es inmutable** y se identifica por `eventId` determinista (hash de claves de origen). Reingesta = no-op, salvo corrección de una traducción: mismo `eventId` con `parserRev` mayor sustituye las medidas (auditado, D56): solo `tokens`, `reported`, `speed`, `durationMs`, `model.raw`, `initiator`, `effort`, `contextLimit` y `estimated`; `occurredAt`, `tool.kind`, `session`, `context` y `provider.raw` son inmutables (si cambian → rechazo `immutable_changed`). Un `eventId` existente de otra persona → rechazo `conflict`; `occurredAt` > ahora + 1 h → rechazo `clock` (D114); anterior a `FORGE_LAUNCH_DATE` → rechazo `before_launch` (D214). En un periodo cerrado no cambia su snapshot: la diferencia se publica como ajuste en el siguiente cierre, como un consumo tardío (invariante 7, D55, D104).
2. **Un Project pertenece a exactamente un Client**. Los proyectos internos de Redmine (Interno, Formación, I+D, Preventa…) pertenecen al cliente "Hiberus Industria 5.0" (D78).
   Los clientes los crea un manager en Forge, sin origen externo (D86): nombre único, y solo se archiva un cliente sin proyectos activos (D147); el interno no se archiva.
3. **Una imputación resuelta tiene exactamente una partida** (D85): sin repartos. El proyecto y el cliente son los de la partida. Un consumo sin resolver no tiene partida y aparece en «Horas» como "Sin tarea".
4. **Partida obligatoria, work item opcional** (D35, D98): `chargeCodeId` siempre en una imputación resuelta. `workItemId` sale de la rama, o de una decisión explícita hacia una issue, **con independencia de cómo se resolvió la partida**: una asignación manual a otra partida no borra la issue.
5. **ChargeCode pertenece a un Project**. Sin asignación manual ni contexto activo, la partida es la del WorkItem. Un WorkItem sin ChargeCode no resuelve la partida, pero el consumo conserva su `workItemId`.
6. **Sin reglas**: la imputación solo depende de asignaciones manuales, contexto activo y vínculos rama → work item → partida (D85, D98).
7. **Periodo cerrado = congelado**: su snapshot no cambia; los cambios de vínculos y precios solo afectan a periodos abiertos. Los consumos que llegan tarde a un periodo cerrado, y las medidas corregidas por un `parserRev` mayor (D56), sí se imputan y valoran, y su diferencia se reporta como ajuste en el siguiente cierre (D55, D104). Reapertura solo `manager`, auditada.
8. **Valoración reproducible**: toda valoración referencia la versión de precio, el precio por unidad y el FX usados.
9. **Privacidad**: ningún agregado contiene texto de prompts, respuestas o código; el receptor filtra con lista blanca de campos (D4). `Session.title` queda reservado (títulos opt-in fuera del MVP, D80).
10. **Día confirmado = imputación congelada** (D70): los usos de un día confirmado no cambian de destino hasta que se reabre el día.
11. **Comparaciones con muestra mínima** (D91): una mediana por tipo de issue solo se muestra con al menos 10 issues entregadas (D99) de ese tipo en la muestra de esa medida; con menos, se indica que no hay referencia.

## Contrato canónico de ingesta: `UsageEvent v1`

Fuente de verdad: `contracts/usage-event.v1.schema.json` (JSON Schema 2020-12). Tipos Go y TS se **generan** de él. El daemon traduce cada fuente a este contrato (ACL de borde); el servidor nunca ve formatos de harness.

```jsonc
{
  "schema": "forge.usage.v1",
  "eventId": "sha256:…",              // hash(tool, sourceKey) — determinista; serialización en D110
  "occurredAt": "2026-12-04T10:31:22.120Z",
  "deviceId": "0193f2a1-…",          // uuid v7 asignado en registro; la persona sale del JWT y el dispositivo debe ser suyo (si no, 403)
  "tool": { "kind": "claude_code", "version": "2.1.336" },  // versión del harness: cada daemon traduce la suya; /admin/health lista las que hay en uso (D104)
  "parserRev": 1,                     // revisión de la tabla de equivalencias (D56)
  "session": { "externalId": "8f1c…", "parentExternalId": null, "title": null },   // parentExternalId: sesión padre de un subagente (D109); title: reservado (opt-in fuera del MVP)
  "provider": { "raw": "anthropic" }, // proveedor tal como lo nombra la herramienta
  "model": { "raw": "claude-sonnet-5-5-20261015" },
  "tokens": { "input": 1200, "output": 830, "cacheRead": 54000,
              "cacheWrite5m": 0, "cacheWrite1h": 2100, "reasoning": 0 },
  "speed": "standard",               // standard | fast (fast mode se factura más caro, D57)
  "reported": { "costUsd": null, "credits": null },   // Claude Code va sin coste (04); el traductor convierte unidades propias (p. ej. nano AIU) a créditos
  "context": {
    "repo": "github.com/hiberus-i50/vw-picking",   // null si no es repo git
    "branch": "56-cambiar-color-boton",
    "path": "~/dev/vw-picking/web",                     // relativa al home (~), separador '/', sin usuario; agrupa lo pendiente en «Horas»
    "pathKind": "posix"                             // posix | windows | wsl
  },
  "durationMs": 4210,
  "initiator": "agent",              // agent | subagent | compaction | null (D89)
  "effort": "high",                  // low | medium | high | max | null: nivel de razonamiento (D89)
  "contextLimit": 200000,             // prompt máximo que permite el harness, en tokens | null (D107)
  "estimated": false                  // true si la fuente no da tokens exactos
}
```

Notas:

- **`eventId`** (D110): `"sha256:"` + hex en minúsculas de sha256 sobre los bytes UTF-8 de las partes unidas por `\x1f` (primera parte, `tool.kind`; enteros en decimal sin ceros a la izquierda). Una parte con `\x1f` hace el registro malformado. Formato validado por el schema (`^sha256:[0-9a-f]{64}$`) y vectores fijos en `contracts/fixtures/event-id.json`.
- **Obligatorios y nulos** (P1.1): todos los campos son obligatorios salvo `session.parentExternalId`, `session.title`, `initiator`, `effort` y `contextLimit`, que pueden faltar (ausente = `null`). Admiten `null`: `tool.version`, `reported.*`, `context.*`, `durationMs` y los opcionales. `occurredAt` es RFC 3339 con cualquier desfase; el CLI lo emite en UTC.
- **Campos desconocidos** (D112): el servidor los ignora (no hay `additionalProperties: false`); un campo nuevo se publica antes en el servidor que en el CLI.
- `tool.kind` es una cadena (`^[a-z][a-z0-9_]*$`), no un enum: añadir un harness no cambia el contrato.
- **Semántica de `tokens`**: `input` = tokens de entrada **no cacheados** (excluye `cacheRead` y `cacheWrite*`), como Anthropic. Las ACL cuyas fuentes incluyen la caché en el input (p. ej. Copilot CLI) restan antes de emitir. `output` y `reasoning` también son disjuntos (D111): Forge envía toda la salida en `output` con `reasoning = 0`, que significa «sin desglose», no «sin razonamiento».
- `tokens` siempre presente (ceros si la fuente no los da, con `estimated: true` y `reported` relleno).
- **`initiator` y `effort`** (D89) son opcionales y nulos si la fuente no los da. `agent` es el hilo principal. `effort` se normaliza a `low|medium|high|max`; "por defecto" o desconocido → nulo. Cómo los obtiene cada harness: `12-telemetry.md` § Equivalencias.
- **`session.parentExternalId`** (D109) es opcional: el id externo de la sesión padre cuando el harness abre una sesión propia para un subagente (opencode, `parentID`). Nulo en Claude Code, Copilot CLI y el agente Copilot de VS Code, donde el subagente comparte la sesión; el agente Local de VS Code da la suya si su llamada trae `copilot_chat.parent_chat_session_id`. El CLI no calcula la raíz: la resuelve el servidor.
- **`contextLimit`** (D107) es opcional: el prompt máximo que el harness permite para ese modelo. Lo da Claude Code (`context_window_size`); nulo si la fuente no lo da: el servidor usa entonces el último visto para el mismo proveedor y modelo y, si no hay, `models.context_window`.
- Lo demás de la forma de trabajar **se deriva en el servidor** (reglas en `11-insights.md`): tamaño de contexto (`input + cacheRead + cacheWrite*`) sobre el límite efectivo, tasa de caché, subagentes, compactaciones, duración y número de llamadas de cada sesión.
- **Solo canales que Forge registra** (D58): el CLI descarta en local los consumos de canales `(tool.kind, provider.raw)` que no estén en la lista que publica el servidor; solo envía un contador por canal descartado en el heartbeat.
- La **Subscription** no viaja en el evento ni se guarda en él: `valuation` la resuelve al valorar con `(tool.kind, provider.raw)` → `channel_mappings` y la guarda en `valuations` (D117) (seed versionado: cambia con una migración del servidor, sin tocar el CLI; D96). Ej.: `(opencode, "litellm")` → LiteLLM/TensorX; `(opencode, "github-copilot")` → Copilot; Codex de terminal → Codex, a 0 € (D213).
- El **ModelRef** canónico lo resuelve `pricing` con alias (`model_aliases`) cuando `valuation` valora, creando el alias (`auto` si la coincidencia con models.dev es única, `pending` si no; D139, D140) y mapeo confirmable en Catálogo; se guarda en `valuations`, no en el evento (D117).

## Eventos internos (jobs pg-boss)

| Job | Emisor | Consumidor | Efecto |
|---|---|---|---|
| `attribution.resolve` | usage (tras ingesta, deduplicado) + worker al arrancar + cron 5 min | attribution | Barrido: resolver todo consumo sin imputación vigente (D102) |
| `attribution.recompute` | catalog (campo «Redmine», rama vinculada, issue nueva, partida) | attribution | Recalcular ámbito afectado en periodos abiertos, sin tocar días confirmados (D70) |
| `valuation.value` | usage (tras ingesta, cola `stately`) + worker al arrancar + cron 5 min | valuation | Barrido (D102, D143): valorar lo nuevo de la lista de cambios (también las medidas corregidas con un `parserRev` mayor, en cualquier periodo, D56), reintentar los pendientes (D144) y, si cambió la huella de pricing (alias decidido, precio, precio por unidad) o de `channel_mappings` (D117), revalorar los meses abiertos |
| `pricing.snapshot` | cron diario (17:30 de Madrid), worker al arrancar y valuation (usos `no_fx`, como mucho una vez por hora) | pricing | Snapshot models.dev + FX BCE |
| `catalog.syncRedmine` / `catalog.syncGithub` | Redmine: cron horario (no tiene webhooks, D146) · GitHub: cada 15 min (D151) · los dos: al arrancar el worker, con «Sincronizar», al guardar una clave y al dar de alta o recuperar un proyecto (D148) | catalog | Refrescar partidas (con horas estimadas) / work items (tipo, etiquetas, reaperturas) / ramas / cambios (tamaño, revisiones, CI; D90) |
| `catalog.githubSignal` | webhook de GitHub aceptado | catalog | Releer el recurso del aviso (D121) |
| `reporting.prComment` | cron cada 15 min (el debounce) y catalog al mergearse una PR | reporting | Upsert del comentario de coste en las PRs cuyo cuerpo cambió (no en repos públicos, D177) |
| `timesheets.export` `{personId, day}` | timesheets (confirmar día; reabrir no envía, D161) / `timesheets.exportPending` | timesheets | Crear, corregir o borrar entradas `[Forge]` en Redmine de un día confirmado, con reconciliación (D70, D160); uno a la vez por persona-día (cola `stately`, D161) |
| `timesheets.exportPending` `{personId?}` | cron horario (a los 15) / identity (clave Redmine guardada) | timesheets | Encolar los días con filas `pending` o `failed` transitorias; con `personId` (clave nueva), también las rechazadas (D162) |
| `reporting.refresh` | cron 5 min y worker al arrancar | reporting | Refrescar vistas materializadas |
