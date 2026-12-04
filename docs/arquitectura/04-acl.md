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

Abrir **solo lectura** (`file:…?mode=ro`), tolerar WAL/bloqueos (reintentar). Cursor por `assistant_usage_events.id` (INTEGER autoincrement).

**Esquema verificado** (schema_version 6, local):
- `assistant_usage_events`: `id` PK autoinc, `session_id` → sessions, `turn_index`, `agent_id`, `parent_tool_call_id`, `model`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `reasoning_tokens`, `total_nano_aiu`, `request_multiplier`, `duration_ms`, `time_to_first_token_ms`, `inter_token_latency_ms`, `initiator` (`user|agent|sub-agent|compaction`), `api_endpoint`, `reasoning_effort`, `finish_reason`, `content_filter_triggered`, `token_details_json`, `created_at`.
- `sessions`: `id`, `cwd`, `repository`, `host_type`, `branch`, `summary` (**contenido: no leer**), `created_at`, `updated_at`.
- **Una fila por llamada a la API** (incluye subagentes y compactación) → se puede sumar sin doble conteo.

| Origen | Destino |
|---|---|
| `model` | `model.raw` |
| `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `reasoning_tokens` | `tokens.*` (`cache_write` → `cacheWrite5m`). Nota: `input_tokens` **incluye** cache read/write; el contrato espera input **sin caché** → `tokens.input = input − cache_read − cache_write` (coincide con la facturación en 1739/1742 filas) |
| `total_nano_aiu` | `reported.nanoUnits` — **coste exacto**: créditos = nano / 1e9; USD = nano / 1e11 |
| `id` | `eventId = hash("copilot_cli", session_id, id)` |
| `sessions.cwd/repository/branch` | `context.*` |
| — | `provider.raw = "github-copilot"` |

**Conversión verificada (confianza alta):** 1 AIU = 1 crédito = 0,01 $; 1 AIU = 1e9 nano AIU. Fuentes: [OTEL reference](https://docs.github.com/en/copilot/reference/enterprise-administrators/opentelemetry-reference), [SDK usage & billing](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing) (`totalNanoAiu / 1e9`), [Models and pricing](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing); opencode `packages/ai/src/protocols/shared.ts` (`nanoAiu / 100_000_000_000`); comprobado localmente: `Σ tokenCount × costPerBatch / batchSize == total_nano_aiu` en 1742/1742 filas.

⚠️ **Las tarifas de GitHub cambian y difieren del catálogo** (p. ej. gpt-5.3-codex se facturó a 0,9× la tarifa actual): usar siempre `total_nano_aiu` como coste; **nunca** una tabla de precios fija. `request_multiplier` / `github.copilot.cost` son multiplicadores, **no** dinero. `events.jsonl` (`session.usage_checkpoint`/`shutdown`) son **totales acumulados** que pueden repetirse con `--resume`: no usar como fuente.

⚠️ Verificar en F1 la conversión `nano_aiu` → créditos con un caso real contrastado con github.com (Ajustes › Copilot).

### Copilot en VS Code

**Verificado en código** (`microsoft/vscode@main/extensions/copilot/`, v0.78; el repo `vscode-copilot-chat` está archivado y se movió a VS Code). Hay **dos pipelines OTEL** y hay que activar ambos:

| Pipeline | Settings (scope `application`) | Cubre |
|---|---|---|
| Extension host | `github.copilot.chat.otel.{enabled, exporterType, outfile, captureContent, resourceAttributes…}` | Harness local, agente Claude, wrapper Copilot |
| Agent Host (proceso aparte) | `chat.agentHost.otel.{enabled, exporterType, outfile, captureContent}` | Sesiones del Agent Host |

- Variables de entorno con **precedencia sobre settings**: `COPILOT_OTEL_ENABLED`, `COPILOT_OTEL_FILE_EXPORTER_PATH`, `COPILOT_OTEL_CAPTURE_CONTENT=false`, `OTEL_RESOURCE_ATTRIBUTES`. Si hay `outfile`, `exporterType` se fuerza a `file`.
- Rutas de settings de usuario: macOS `~/Library/Application Support/Code/User/settings.json`, Windows `%APPDATA%\Code\User\settings.json`, Linux `~/.config/Code/User/settings.json`. Edición JSONC preservando comentarios (`tailscale/hujson`) + backup. `outfile` **absoluta** (no expande `~`). `captureContent` siempre `false`.

**Formato del fichero:** **no es OTLP JSON**. Una línea = un `ReadableSpan` del SDK serializado (atributos de recurso repetidos, timestamps `[sec, nanos]`); spans, logs y métricas **mezclados** en el mismo fichero → quedarse solo con registros de span (`traceId` + `name`).

| Span | Uso |
|---|---|
| `chat <model>` (1 por llamada LLM) | **Fuente de consumo**: `gen_ai.request.model`/`gen_ai.response.model`, `gen_ai.usage.input_tokens`, `output_tokens`, `cache_read.input_tokens`, `cache_creation.input_tokens`, `reasoning.output_tokens`, `gen_ai.conversation.id`, `copilot_chat.chat_session_id`, `parent_chat_session_id`, **`copilot_chat.copilot_usage_nano_aiu`** (coste exacto cuando la API lo devuelve → misma conversión que Copilot CLI) |
| `invoke_agent` | **Solo contexto** (no sumar tokens: son totales): `github.copilot.git.repository`, `github.copilot.git.branch`, `github.copilot.git.commit_sha`. Unir con `chat` por `traceId`/span padre; spans de fondo sin padre → por `parent_chat_session_id` |

| Origen | Destino |
|---|---|
| `chat`: modelo, tokens, nano AIU | `model.raw`, `tokens.*` (verificar si `input_tokens` incluye caché y normalizar), `reported.nanoUnits` |
| `invoke_agent` (mismo trace): repo, rama | `context.repo`, `context.branch` |
| `copilot_chat.chat_session_id` | `session.externalId` |
| `traceId` + `spanId` | `eventId = hash("copilot_vscode", traceId, spanId)` |
| — | `provider.raw = "github-copilot"` |

**Sin contexto git** (carpeta no repo, multi-root ambiguo): no hay atributo de carpeta/cwd. Fallback: `chat_session_id` → `<userData>/User/workspaceStorage/<hash>/chatSessions/<chatSessionId>.json(l)` → `workspace.json` del mismo directorio da la URI de la carpeta → `gitctx`. Ventanas vacías: `globalStorage/emptyWindowChatSessions` → bandeja (`nocontext`). Solo se lee el **nombre de fichero** y `workspace.json`, nunca el contenido de las sesiones.

**Remote-WSL / Remote-SSH:** la extensión corre en el **host remoto** (extension kind `workspace`), pero los settings `application` **se heredan del usuario local y no se pueden sobrescribir en remoto** → un `outfile` de Windows no sirve dentro de WSL. Solución: el daemon de la distro WSL (es un dispositivo propio, D14) escribe en `~/.vscode-server/server-env-setup` (script que VS Code Server ejecuta al arrancar) `COPILOT_OTEL_ENABLED=true` y `COPILOT_OTEL_FILE_EXPORTER_PATH=<ruta en WSL>`; como el entorno tiene precedencia sobre settings, el fichero se escribe en WSL y lo lee el daemon de WSL. El fallback `workspaceStorage` queda en el lado Windows (URIs `vscode-remote://wsl+<distro>/…` → resolver al dispositivo WSL o bandeja).

⚠️ **Verificar en P1.3 con ficheros reales:** (a) que `chat_session_id` = nombre del fichero en `chatSessions`; (b) forma exacta de cada línea; (c) que `server-env-setup` se aplica en WSL y en SSH y si el Agent Host respeta las variables de entorno; (d) si `input_tokens` incluye caché.

### opencode v2 (`@opencode/cli` 2.x)

**Verificado** en código (`anomalyco/opencode` tags `v2.4.4`, `v1.18.35`) y en una BD local v2.3.0 (solo esquema y números).

**Ruta de la BD** (`packages/util/src/global-roots.ts`, `packages/cli/src/database-path.ts`): `$OPENCODE_DB` (relativa → bajo el dir de datos) o `${XDG_DATA_HOME:-~/.local/share}/opencode/opencode.db`. Canales no estándar escriben `opencode-<canal>.db` → **buscar `opencode*.db`**. Comprobación: `opencode debug paths db`.

| SO | Ruta por defecto |
|---|---|
| macOS / Linux | `~/.local/share/opencode/opencode.db` (en macOS **no** está en `~/Library`) |
| Windows | `%USERPROFILE%\.local\share\opencode\opencode.db` (rutas guardadas con `/`: `C:/…`) |
| WSL | home Linux de la distro (BD distinta de la de Windows) |

**v1 y v2 comparten fichero**: tablas v1 (`session`, `message`, `part`) y v2 (`session_v2`, `session_message`, `session_part`) conviven; v2 importa v1 una vez (`kv['migration.v1-v2']`) **conservando los `id`** → tablas v1 congeladas. Detectar v2: existe `session_v2`.

**Esquema v2** (`core/src/session/sql.ts`): `session_message(id PK 'msg_…', session_id, type, seq, time_created, time_updated, data JSON)`; `session_v2(directory, path, project_id, parent_id, version, …totales)`; `project(worktree, vcs)`. **Una fila `type='assistant'` = un paso/llamada LLM**; `type='compaction'` también cuesta.

| Origen (`session_message.data`) | Destino |
|---|---|
| `$.model.providerID`, `$.model.id` | `provider.raw`, `model.raw` |
| `$.tokens.input` (sin caché), `$.tokens.output` (sin reasoning), `$.tokens.reasoning`, `$.tokens.cache.read`, `$.tokens.cache.write` | `tokens.input`, `output`, `reasoning`, `cacheRead`, `cacheWrite5m` |
| `$.cost` (USD; prioriza el coste reportado por el proveedor) | `reported.costUsd` (**si es 0 y el proveedor es de pago, se ignora**: D29) |
| `$.time.completed` | `occurredAt` |
| `session_v2.directory` (+ `project.worktree`) | `context.path` → `gitctx` |
| `session_message.id` | `eventId = hash("opencode", id)` |
| `$.content` | **nunca seleccionar** (texto) |

**Lectura incremental:**
- Filas que se actualizan durante el streaming → solo **completadas**: `$.time.completed IS NOT NULL` (o `$.status IN ('completed','failed')` en compactación). Filas abandonadas sin completar y sin tokens → descartar tras 24 h.
- Cursor por `time_created` (indexado) con **ventana de 24 h hacia atrás** y upsert idempotente por `id`; avanzar el cursor hasta la fila incompleta más antigua.
- BD en **WAL** (`busy_timeout=5000`): abrir `mode=ro` (no `immutable`), `busy_timeout` propio, transacciones cortas (la BD puede pesar >1 GB).
- Subagentes en sesiones hijas (`parent_id`): contar por mensaje, **nunca** sumar totales de sesión.

```sql
SELECT m.id, m.type, m.time_created,
  json_extract(m.data,'$.model.providerID') provider, json_extract(m.data,'$.model.id') model,
  json_extract(m.data,'$.tokens.input') tin, json_extract(m.data,'$.tokens.output') tout,
  json_extract(m.data,'$.tokens.reasoning') treas,
  json_extract(m.data,'$.tokens.cache.read') tcr, json_extract(m.data,'$.tokens.cache.write') tcw,
  json_extract(m.data,'$.cost') cost, json_extract(m.data,'$.time.completed') t_done,
  s.directory, s.parent_id, p.worktree
FROM session_message m JOIN session_v2 s ON s.id = m.session_id
LEFT JOIN project p ON p.id = s.project_id
WHERE m.type IN ('assistant','compaction') AND m.time_created >= :cursor - :lookback_ms
  AND (json_extract(m.data,'$.time.completed') IS NOT NULL
       OR json_extract(m.data,'$.status') IN ('completed','failed'))
ORDER BY m.time_created, m.id;
```

**BD solo v1** (sin `session_v2`): `message.data` con `$.providerID`, `$.modelID`, `$.tokens{…}`, `$.cost`, `$.time.completed`, `$.path.cwd`; dedupe por `id` y preferir v2 si existen ambas. Almacenamiento JSON pre-1.2 (`<data>/storage/…`): no soportado salvo que aparezca en el equipo.

⚠️ **opencode no guarda la rama.** Se obtiene con `git` sobre `directory` **en el momento de recoger**, así que solo es fiable si la lectura es cercana a la llamada. Regla: rellenar `context.branch` solo si `now − time.completed ≤ 15 min` (operación normal del daemon cada 60 s); en backfill o lecturas tardías `branch = null` → se imputa por regla de carpeta/repo (proyecto) y no a una issue incorrecta. Mejora posible (no MVP): que el plugin Forge de opencode registre la rama por mensaje.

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
