# 04 · Capas anticorrupción (ACL)

Cada sistema externo habla su idioma. Una ACL es un adaptador que **traduce en ambos sentidos** entre ese idioma y el dominio, de forma que ningún concepto externo (issue, time_entry, nano_aiu, providerID…) contamine `domain/` ni `application/`.

## Principios

1. **Puerto en el dominio, adaptador fuera.** `application` declara el puerto con tipos del dominio (p. ej. `ChargeCodeSource.listFor(person): ChargeCodeCandidate[]`). La ACL lo implementa.
2. **Traducción explícita y testeada.** Cada ACL tiene un `translator` puro (sin I/O) con tests sobre **fixtures reales anonimizados** (`testdata/` en Go, `__fixtures__/` en TS) y un `client` fino de I/O.
3. **Validación en el borde.** Toda respuesta externa se parsea con Zod (TS) o structs estrictas (Go). Si el formato cambia, la ACL falla con error claro y métrica, nunca propaga datos corruptos.
4. **Tolerancia a campos desconocidos, intolerancia a semántica dudosa.** Campos nuevos se ignoran; si falta un campo obligatorio, el registro se descarta y se cuenta (`forge doctor` y `/admin/health` lo muestran).
5. **Identidad externa opaca.** Los IDs externos se guardan como `ExternalRef(system, kind, externalId)`; el dominio nunca interpreta su formato.
6. **Versionado de formatos no documentados.** Los recolectores detectan versión de la herramienta y eligen parser; un formato desconocido se reporta y no rompe el resto.

## Mapa de ACL

| ACL | Lado | Dirección | Puerto(s) del dominio |
|---|---|---|---|
| Recolectores de harness | CLI (Go) | externo → `UsageEvent v1` | contrato de ingesta |
| `channel_mappings` | Servidor (config) | `(tool, provider.raw)` → `Subscription` | `usage.SubscriptionResolver` |
| `model_aliases` | Servidor | `model.raw` → `ModelRef` | `pricing.ModelResolver` |
| models.dev | Servidor | precios → `PriceVersion` | `pricing.PriceFeed` |
| BCE | Servidor | XML de tipos → `FxRate` | `pricing.FxFeed` |
| Redmine | Servidor | proyectos/tareas → candidatos de `Project`/`ChargeCode`; `TimeEntry` → time_entries | `catalog.ChargeCodeSource`, `timesheets.TimeEntrySink` |
| GitHub | Servidor | issues/ramas/PRs/Projects → `WorkItem`/`ChangeRequest`; resumen → comentario PR | `catalog.WorkItemSource`, `catalog.ChargeCodeFieldSync`, `reporting.ChangeRequestPublisher` |
| Keycloak | Servidor | claims JWT → `Person`/roles | `identity.IdentityProvider` |

---

## ACL de harnesses (CLI)

Interfaz común (`cli/internal/collect/collector.go`):

```go
type Collector interface {
    Kind() string                                   // "claude_code", "opencode", …
    Detect(env Env) Detection                       // instalado? versión? rutas? telemetría activa?
    Collect(ctx context.Context, cur Cursor, since time.Time) ([]event.UsageEvent, Cursor, error)
}
```

- `since` = inicio del mes en curso en el primer run (backfill D25); después, cursor incremental.
- Cada recolector resuelve `context.repo` y `branch` con `gitctx` (cacheado por ruta; si la ruta ya no existe, `repo=null` y se conserva `path`).
- Normalización de ruta: sustituir home por `~`, separador `/`, eliminar nombre de usuario; `pathKind` indica el origen.

### Claude Code

| Fuente | Ruta | Uso |
|---|---|---|
| Transcripts JSONL (principal, D30) | `$CLAUDE_CONFIG_DIR` o `~/.claude/projects/<cwd-codificado>/<session>.jsonl` (Windows: `%USERPROFILE%\.claude\…`) | Backfill e incremental |
| OTEL (opcional, mejora) | `claude_code.api_request` | Futuro; no necesario para MVP |

Traducción (líneas `type: "assistant"`):

| Origen | Destino |
|---|---|
| `message.model` | `model.raw` |
| `message.usage.input_tokens` / `output_tokens` | `tokens.input` / `tokens.output` |
| `message.usage.cache_read_input_tokens` | `tokens.cacheRead` |
| `message.usage.cache_creation.ephemeral_5m_input_tokens` / `ephemeral_1h_input_tokens` (fallback `cache_creation_input_tokens` → 5m) | `tokens.cacheWrite5m` / `cacheWrite1h` |
| `timestamp`, `sessionId`, `cwd`, `gitBranch`, `version` | `occurredAt`, `session.externalId`, `context.path`, `context.branch`, `tool.version` |
| — | `provider.raw = "anthropic"`, `reported.costUsd = null` |
| `eventId` | `hash("claude_code", sessionId, message.id, requestId)`; si una llamada aparece en varias líneas, **quedarse con la última** (usage final) |

⚠️ Formato no documentado: tests con fixtures de varias versiones. Retención local por defecto ~30 días → el daemon debe leer al menos a diario.

### Copilot CLI

| Fuente | Ruta | Uso |
|---|---|---|
| `session-store.db` (principal) | `$COPILOT_HOME` o `~/.copilot/session-store.db` | Tabla `assistant_usage_events` (1 fila/llamada) + `sessions` (cwd, repository, branch) |

Abrir **solo lectura** (`file:…?mode=ro`), tolerar WAL/bloqueos (reintentar). Cursor por `rowid`/`created_at`.

| Origen | Destino |
|---|---|
| `model`, tokens input/output/cache_read/cache_write/reasoning | `model.raw`, `tokens.*` |
| `total_nano_aiu` | `reported.nanoUnits` (conversión a créditos en servidor, ver 06) |
| `sessions.cwd/repository/branch` | `context.*` |
| — | `provider.raw = "github-copilot"` |

⚠️ Verificar en F1 la conversión `nano_aiu` → créditos con un caso real contrastado con github.com (Ajustes › Copilot).

### Copilot en VS Code

| Fuente | Ruta | Uso |
|---|---|---|
| OTEL a fichero | `forge setup` activa en settings de usuario de VS Code: `github.copilot.chat.otel.enabled=true`, `exporterType="file"`, `outfile=<dir forge>/vscode-otel.jsonl` | El daemon hace *tail* del fichero |

Rutas de settings: macOS `~/Library/Application Support/Code/User/settings.json`, Windows `%APPDATA%\Code\User\settings.json`, Linux `~/.config/Code/User/settings.json`. Edición **preservando comentarios** (JSONC, librería `tailscale/hujson`) y con copia de seguridad.

| Origen (spans `chat` / `invoke_agent`) | Destino |
|---|---|
| `gen_ai.request.model` | `model.raw` |
| `gen_ai.usage.input_tokens` / `output_tokens` / cache | `tokens.*` |
| `session.id` / `gen_ai.conversation.id` | `session.externalId` |
| (workspace) | `context.path` — ⚠️ **verificar en F1** qué atributo da la carpeta de trabajo; si no existe, `context` vacío → bandeja |

Sin coste reportado: créditos se calculan en servidor (`estimated=false` en tokens, valoración marcada como calculada). ⚠️ Verificar con VS Code conectado a WSL (Remote) dónde corre la extensión y dónde escribe el fichero.

### opencode v2 (`@opencode/cli` 2.x)

| Fuente | Ruta | Uso |
|---|---|---|
| `opencode.db` (principal) | `$OPENCODE_DB` o `${XDG_DATA_HOME:-~/.local/share}/opencode/opencode.db` (Windows: `%USERPROFILE%\.local\share\opencode\opencode.db`) | Mensajes de asistente / pasos con tokens y coste |
| Plugin Forge (F3, opcional) | `~/.config/opencode/plugins/forge` | Solo **toast** de contexto (D33); no recolecta |

| Origen | Destino |
|---|---|
| `providerID`, `modelID` | `provider.raw`, `model.raw` |
| `tokens.{input,output,reasoning,cache.read,cache.write}` | `tokens.*` (`cache.write` → `cacheWrite5m`) |
| `cost` | `reported.costUsd` (**si es 0 y el proveedor es de pago, se ignora**: D29) |
| `session.directory` | `context.path` → `gitctx` |

⚠️ Inspeccionar el esquema real (`.schema`) en F1 y fijarlo en fixtures; opencode v1 (`opencode-ai` 1.x) también puede estar instalado: detectar ambos.

### Kiro (fase posterior)

Solo créditos por interacción (sin tokens). `tokens` a cero, `estimated=true`, `reported.credits`. Fuentes a investigar: `~/.kiro/sessions/cli/*.json`, `/usage`.

---

## ACL de Redmine (servidor)

Autenticación: **clave de acceso a la API personal** de cada persona (`X-Redmine-API-Key`), cifrada en BD (D18). Forge actúa como esa persona.

| Redmine | Dominio | Notas |
|---|---|---|
| `GET /projects.json` (los visibles por la persona) | candidatos de `Project` con `ExternalRef(redmine, project, id)` | Prerrellenan el catálogo (D23); un manager decide cliente y alta |
| `GET /issues.json?project_id=…&status_id=open` | `ChargeCode` con `ExternalRef(redmine, issue, id)` | Las tareas Redmine son **partidas**, no work items (D46) |
| `GET /time_entries.json?user_id=me&from&to` | horas ya imputadas (para avisos de jornada) | Solo lectura |
| `TimeEntry` confirmado | `POST /time_entries.json` (`issue_id`, `spent_on`, `hours`, `comments`, `activity_id`) | Actividad por defecto configurable por proyecto |

`comments` de la entrada: `"[Forge] #56 Cambiar color botón X; #57 …"` (títulos de work items — son metadatos de GitHub, no contenido de prompts).

## ACL de GitHub (servidor)

GitHub App de la organización (D17/D28). Permisos: *Issues: read*, *Pull requests: read & write* (comentario), *Contents: read* (ramas), *Metadata: read*, organización *Projects: read & write*. Webhooks: `issues`, `pull_request`, `create` (rama), `projects_v2_item`.

| GitHub | Dominio |
|---|---|
| Issue | `WorkItem` (`ExternalRef(github, issue, owner/repo#n)`, título, estado, repo) |
| Rama vinculada a issue (`linkedBranches` GraphQL) | `WorkItem.branches[]` — **vínculo oficial** (D47) |
| Número inicial en nombre de rama (`56-…`) | pista de `WorkItem` (fallback) |
| PR | `ChangeRequest` (autor, rama head, estado, issues que cierra `closingIssuesReferences`) |
| Campo single-select "Redmine" del Project | `WorkItem.chargeCodeId` (D48) |
| `ChangeRequestCostSummary` (dominio) | comentario PR con marcador `<!-- forge:pr-cost -->` (upsert, no duplicar) |

**Sincronización del campo "Redmine"** (`ChargeCodeFieldSync`):
1. Leer opciones actuales del campo (con `id`, `name`, `color`, `description`).
2. Calcular lista deseada = partidas abiertas del proyecto Forge vinculado; partidas cerradas se mantienen renombradas `"(cerrada) …"`.
3. Enviar **lista completa con `id` de las existentes** mediante `updateProjectV2Field` (sobrescribe la lista; sin `id` se pierden valores asignados).
4. Guardar mapeo `optionId ↔ chargeCodeId` en `external_refs`.

## ACL de precios y tipos de cambio

- **models.dev** (`https://models.dev/api.json`): `providers[p].models[m].cost.{input,output,cache_read,cache_write,reasoning,context_over_200k,tiers}` en USD/1M tokens → `PriceVersion(provider, model, components, validFrom)`. Solo se inserta versión nueva si cambia algún componente.
- **BCE**: `https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml` → `FxRate(USD→EUR, date)`. Fines de semana/festivos: último valor publicado.

## ACL de Keycloak

JWT validado por JWKS. Claims → `Person` (`sub`, `email`, `name`); roles de cliente `forge-user`, `forge-manager`. Alta automática de `Person` en el primer acceso; rol funcional (pm/qa/dev/manager) se gestiona en Forge.
