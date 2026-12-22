# 04 · Capas anticorrupción (ACL)

Cada sistema externo habla su idioma. Una ACL es un adaptador que **traduce en ambos sentidos** entre ese idioma y el dominio, de forma que ningún concepto externo (issue, time_entry, nano_aiu, providerID…) contamine `domain/` ni `application/`.

## Principios

1. **Puerto en `application`, adaptador fuera.** `application` declara el puerto con tipos del dominio (p. ej. `ChargeCodeSource.listFor(person): ChargeCodeCandidate[]`). La ACL lo implementa.
2. **Traducción explícita y testeada.** Cada ACL tiene un `translator` puro (sin I/O) con tests sobre **fixtures reales anonimizados** (`testdata/` en Go, `__fixtures__/` en TS) y un `client` fino de I/O.
3. **Validación en el borde.** Toda respuesta externa se parsea con Zod (TS) o structs estrictas (Go). Si el formato cambia, la ACL falla con error claro y métrica, nunca propaga datos corruptos.
4. **Tolerancia a campos desconocidos, intolerancia a semántica dudosa.** Campos nuevos se ignoran. Si falta un campo obligatorio o falla una comprobación de sentido, el registro se descarta y se cuenta (`forge doctor` y `/admin/health` lo muestran). Si lo que falla es el **formato** (estructura ausente o demasiados registros malformados), el recolector se pausa sin perder datos (D104, ver § Cambios de formato).
5. **Identidad externa opaca.** Los IDs externos se guardan como `ExternalRef(system, kind, externalId)`; el dominio nunca interpreta su formato.
6. **Versionado de formatos no documentados.** Los recolectores detectan la versión de la herramienta, eligen parser y declaran el rango de versiones probado (el de sus fixtures). Un formato desconocido pausa solo ese recolector, se reporta y no rompe el resto (D104).
7. **Lista blanca de campos en fuentes con contenido (D4).** Todas las fuentes locales de los harnesses mezclan metadatos con texto de prompts, respuestas, comandos o código, incluso en registros "de metadatos" (y el OTEL de VS Code con `captureContent=false`). Los recolectores leen **solo** los tipos de registro y campos de una lista blanca; nunca vuelcan un registro entero ni lo pasan a logs. Tests con fixtures que comprueban que ningún texto llega al contrato. Detalle por harness en `docs/research/telemetry-feasibility.md`.

8. **Tiempos y reintentos (D138).** Cada llamada a un sistema externo tiene 30 s como máximo, cuerpo incluido (`integrations/http/fetch-text.ts`). El cliente no reintenta: lo hace pg-boss por job (5 veces, espera exponencial desde 1 min, máx. 1 h); agotados, el job queda `failed` y lo cuenta Salud.

## Mapa de ACL

| ACL | Lado | Dirección | Puerto(s) del dominio |
|---|---|---|---|
| Recolectores de harness | CLI (Go) | externo → `UsageEvent v1` | contrato de ingesta |
| `channel_mappings` | Servidor (config) | `(tool, provider.raw)` → `Subscription` | `usage.subscriptionFor`, que llama `valuation` al valorar (D117) |
| `model_aliases` | Servidor | `model.raw` → `ModelRef` | `pricing.ModelResolver` |
| models.dev | Servidor | precios → `PriceVersion` | `pricing.PriceFeed` |
| BCE | Servidor | XML de tipos → `FxRate` | `pricing.FxFeed` |
| Redmine | Servidor | proyectos/tareas → candidatos de `Project`/`ChargeCode`; `TimeEntry` → time_entries | `catalog.ChargeCodeSource`, `timesheets.TimeEntrySink` |
| GitHub | Servidor | issues/ramas/PRs/Projects → `WorkItem`/`ChangeRequest`; resumen → comentario PR | `catalog.WorkItemSource`, `catalog.WorkItemChargeCodeReader`, `reporting.ChangeRequestPublisher` |
| Keycloak | Servidor | claims JWT → `Person`/roles | `identity.IdentityProvider` |

---

## ACL de harnesses (CLI)

Interfaz común (`cli/internal/collect/collector.go`):

```go
type Collector interface {
    Kind() string                                   // "claude_code", "opencode", …
    Detect(env Env) Detection                       // instalado? versión? rutas?
    Tested() VersionRange                           // rango con fixtures (D104)
    Activity(env Env, since time.Time) bool         // ¿hubo actividad de uso en la fuente? Barato, sin leer contenido (D104)
    Collect(ctx context.Context, env Env, cur Cursor, since time.Time) (Batch, Cursor, error)
}
// Opcionales: SchemaDumper (forge debug schema) y FixtureExtractor (forge debug fixtures).
// Batch = eventos + registros malformados (por motivo) + registros candidatos leídos (base del umbral).
// error ErrFormat = formato no reconocido: el ejecutor pausa el recolector y no guarda el cursor.
// Otro error = fallo pasajero: no pausa ni mueve el cursor; se reintenta en la siguiente pasada.
```

- El `deviceId` lo pone el ejecutor (`collect.Runner`), que también aplica las comprobaciones de sentido comunes y guarda, en una sola transacción de `state.db`, los eventos encolados, el cursor y el estado.
- **Cursor** común (`collect.Cursor`): por fichero (offset tras el último `\n`, tamaño e identidad del fichero: dispositivo, inodo y fecha de creación (ext4 reutiliza el inodo de un fichero borrado), o volumen e índice en Windows; si encoge o cambia de identidad se relee desde 0; `collect.ReadLines`; un parser con estado entre pasadas, como el `initiator` de Claude Code, lo guarda en `state` con `collect.ReadLinesWith` y se descarta al releer desde 0) y por marca de tiempo (`TimeFrom` con ventana hacia atrás y suelo `since`).
- `since` = inicio del mes en curso (Europe/Madrid) en el primer run (backfill D25), o la fecha de una relectura (D56); se guarda con el cursor y sirve de suelo.
- Cada recolector resuelve `context.repo` y `branch` con `gitctx` (cacheado por ruta; si la ruta ya no existe, `repo=null` y se conserva `path`).
- **Repo canónico** desde `origin`: `host/owner/name`. Tras renombrar o transferir el repo, el clon mantiene el `origin` viejo: el servidor lo casa por `repositories.aliases` (D118). Si el host es un alias SSH (`git@github-trabajo:org/repo.git`), se resuelve con `ssh -G github-trabajo` (campo `hostname`), cacheado por alias (D66).
- **Rama en el momento de la llamada** (D66): si la fuente no guarda la rama por llamada, `gitctx.branchAt(repo, t)` la obtiene del reflog local (`.git/logs/HEAD` del worktree: cada `checkout: moving from A to B` con su hora). Solo metadatos de git, nunca código. Sin reflog o `t` anterior a la entrada más antigua → `branch = null` (el uso queda "Sin tarea" en «Horas», D85).
- Normalización de ruta: sustituir home por `~`, separador `/`, eliminar nombre de usuario; `pathKind` indica el origen.

### Cambios de formato (D104)

Los harnesses cambian sus ficheros y BD sin avisar, y en el equipo conviven versiones distintas. Cada daemon traduce en su máquina y el evento lleva `tool.version`, así que el servidor no se entera de la diferencia. Objetivo: **un cambio de formato retrasa datos, no los pierde**. Lo aplica un ejecutor común a todos los recolectores (`internal/collect`), no cada recolector:

| Caso | Cómo se detecta | Qué hace |
|---|---|---|
| **Registro malformado** | Falta un campo obligatorio o falla una comprobación de sentido | Se descarta y se cuenta por motivo; el cursor avanza |
| **Formato no reconocido** | `ErrFormat`: falta la estructura esperada (tabla, columna, tipo de línea, ruta JSON clave). O fallan más del 20 % de los registros de una pasada con al menos 20 | El recolector pasa a **en pausa**: no se guarda el cursor ni se encola nada de esa pasada. Los demás recolectores siguen |
| **Fuente activa sin datos** | Durante 24 h la fuente muestra actividad de uso (`Activity`, señal propia de cada harness, desde la última pasada con datos) y el recolector no saca ni eventos ni errores | Desde la primera pasada así, el cursor se **retiene** (un parser que ignora las líneas nuevas no se las salta); a las 24 h, igual que formato no reconocido. Cubre el filtro que deja de casar y devuelve 0 filas sin error. Un falso positivo solo cuesta un aviso: el cursor no se movió y el primer evento lo saca de la pausa |
| **Versión no probada** | `Detect` da una versión posterior al rango de `Tested()` | Se lee con el parser más reciente y se marca «versión no probada» en `doctor` y `/admin/health`. Si falla, entra uno de los casos anteriores |
| **Versión antigua** | Versión anterior al rango | Se lee si se puede, con los campos ausentes a nulo (como `initiator`); `doctor` recomienda actualizar el harness |

- **Reintento**: un recolector en pausa se vuelve a probar al arrancar el daemon (p. ej. tras `forge update`) y cada hora. Si el formato se reconoce, sigue desde su cursor: **no hace falta `resync`**.
- **Plazo**: la pausa no pierde nada mientras el harness conserve los datos. Claude Code borra a los ~30 días (`cleanupPeriodDays`), Copilot CLI y opencode no podan (salvo un *revert* de opencode), y el fichero de VS Code no se trunca en pausa. Ese es el plazo para publicar un CLI con el arreglo.
- **Comprobaciones de sentido** comunes: tokens, créditos y coste no negativos; `occurredAt` ni en el futuro (más de 1 h) ni anterior a 2024; el evento cumple el schema del contrato. El servidor repite la del futuro contra su reloj (rechazo `clock`, D114). Las propias de cada harness, y su señal de actividad, están en su apartado. Son fijas: sin detección estadística.
- **Revisión de versión nueva**: cada versión marcada como no probada se revisa una vez (`forge debug schema` y `forge debug fixtures` en una máquina con esa versión), se añade su fixture y se amplía `Tested()`. Ahí es donde una persona detecta un **cambio de significado** (un campo que sigue existiendo pero cuenta otra cosa), que ninguna validación automática ve.
- **Si un parser leyó mal sin dar error**: se corrige, se sube `parserRev` (D56) y un manager pide desde Salud (`/health`, D105) que los dispositivos afectados relean desde una fecha (respuesta del heartbeat, `09-api-spa.md`).
- **Diagnóstico sin ver datos** (D4): `forge debug schema --tool X` vuelca en local solo la estructura de la fuente: tablas, columnas, claves JSON, tipos de línea y recuentos, sin ningún valor (`collect/schema`: de un valor solo su tipo; claves que parecen datos —rutas, ids, texto— como `<key>`; el tipo de línea solo si es un identificador corto; la fuente se nombra con una etiqueta, no con su ruta). La persona lo revisa y lo adjunta a la incidencia.
- Umbrales (20 %, 20 registros, 24 h, 1 h de margen al futuro y 1 h de reintento) en `[collectors]` de `config.toml`, revisables tras el primer mes.

### Claude Code

| Fuente | Ruta | Uso |
|---|---|---|
| Transcripts JSONL (principal, D30) | `$CLAUDE_CONFIG_DIR` o `~/.claude/projects/<cwd-codificado>/<session>.jsonl` **y** `<cwd-codificado>/<session>/subagents/agent-*.jsonl` (Windows: `%USERPROFILE%\.claude\…`) | Backfill e incremental |
| Llamadas internas (D107) | `<cwd-codificado>/<session>/subagents/model-calls/calls.jsonl.record` | Llamadas que no están en el transcript: la compactación (`source = compact`) |
| OTEL (opcional, mejora) | `claude_code.api_request` | Futuro; no necesario para MVP |

Traducción (líneas `type: "assistant"`):

| Origen | Destino |
|---|---|
| `message.model` | `model.raw` |
| `message.usage.input_tokens` / `output_tokens` | `tokens.input` / `tokens.output` = `output_tokens − thinking_tokens` (D111) |
| `message.usage.output_tokens_details.thinking_tokens` (ausente → 0) | `tokens.reasoning`. Incluido en `output_tokens` (sonda 2026-12-09); `thinking_tokens > output_tokens` → malformado |
| `message.usage.cache_read_input_tokens` | `tokens.cacheRead` |
| `message.usage.cache_creation.ephemeral_5m_input_tokens` / `ephemeral_1h_input_tokens` (fallback `cache_creation_input_tokens` → 5m) | `tokens.cacheWrite5m` / `cacheWrite1h` |
| `message.usage.speed` | `speed` (`standard`/`fast`; ausente → `standard`) |
| `timestamp`, `sessionId`, `cwd`, `gitBranch`, `version` | `occurredAt`, `session.externalId`, `context.path`, `context.branch`, `tool.version` |
| — | `provider.raw = "anthropic"`; si `entrypoint = "sdk-ts"` y no hay `requestId` → `"github-copilot"` (ver § Doble conteo). `reported.costUsd = null` |
| `eventId` | `hash("claude_code", message.id)` — **siempre sin `sessionId`** (también sin `requestId`, p. ej. proxy de Copilot: las copias entre transcripts ocurren igual) y **nunca** con `timestamp` (cada bloque de la misma respuesta lleva el suyo). Línea sin `message.id` (no observado) → se descarta y se cuenta como error de parseo |

**Verificado** (2026-12, 11.079 líneas reales de Claude Code 2.1.x y código de [ccusage](https://github.com/ryoppippi/ccusage) `rust/adapters/claude/src/dedupe.rs`), D57:
- Claude Code escribe **una línea por bloque de contenido** (thinking, text, tool_use) de la misma respuesta, pero las escribe **cuando la respuesta ya ha terminado**: todas llevan el mismo `usage` final y `stop_reason` (0 discrepancias en 3.883 llamadas multilínea). Da igual qué línea se lea → **no hace falta retener llamadas abiertas**. Única precaución: no procesar una última línea sin `\n` (escritura a medias); el cursor por fichero/offset avanza solo hasta el último `\n`.
- **Cursor por fichero** (Claude Code y VS Code): guarda offset, tamaño e identidad del fichero (inodo y fecha de creación). Si el tamaño es menor que el offset o cambia la identidad (fichero reescrito, sustituido o truncado), se relee desde 0 y el dedupe por `eventId` evita duplicados; un fichero borrado se olvida.
- La **misma respuesta aparece en varios ficheros** con el mismo `message.id`/`requestId` (fork de subagente que copia el último mensaje del padre; `/btw` reproduce el uso del padre con **otro** `requestId`; resume). Por eso la clave es `message.id` sin `sessionId` ni `requestId`, y el servidor deduplica globalmente.
- Subagentes en `<session>/subagents/agent-*.jsonl` (`isSidechain: true`, `agentId`); 39 de 80 transcripts locales eran de subagentes → sin ellos se pierde gasto.
- Líneas con `model: "<synthetic>"` (`isApiErrorMessage: true`) tienen uso 0 → descartar.
- Campo `entrypoint` (`cli`, …) disponible para distinguir el origen (ver § Doble conteo).

⚠️ Formato no documentado: tests con fixtures de varias versiones. Retención local por defecto ~30 días (`cleanupPeriodDays`) → el daemon debe leer al menos a diario, y es el plazo para arreglar un recolector en pausa (D104).

**Formato (D104).** Estructura esperada: cada línea es JSON con `type`; una línea `assistant` sin `message.id`, `message.model` o `message.usage` con `input_tokens` y `output_tokens` es malformada (y cuenta para el umbral). Si cambia el nombre del tipo de línea, no hay errores sino silencio: lo detecta la comprobación de fuente activa sin datos. Señal de actividad: algún transcript ha crecido. Comprobación propia: `cache_creation_input_tokens`, si viene, igual a la suma de `ephemeral_5m` y `ephemeral_1h` cuando vienen ambos. `CLAUDE_CODE_SKIP_PROMPT_HISTORY` desactiva los transcripts: `forge doctor` lo comprueba.

**Lista blanca de líneas (principio 7).** El consumo sale de las líneas `assistant` y de las líneas `model_call` de `model-calls` (abajo). Para `initiator` (D89) se leen además, de las líneas `user`, **solo** `origin.kind`, `isMeta`, `isCompactSummary` y el **tipo** de los bloques (`tool_result` o no), nunca su texto; y de `system/compact_boundary`, solo `compactMetadata` (números).

**Llamadas de `model-calls` (D107, verificado 2026-12-09 en 2.1.340 con una compactación manual y otra automática por sonda, D113).** Cada llamada son dos líneas `type: "attachment"` con `attachment.type = "model_call"` y el mismo `source`: la de envío (`attachment.sent`) y la de respuesta (`attachment.came`), unidas por la cadena de `parentUuid` (envío → una línea `user` con `isMeta` → respuesta). Se leen **solo** `attachment.source`, `attachment.sent.model`, `attachment.came.requestId`, `attachment.came.isAborted` y `attachment.came.usage` (mismas claves que `message.usage`), más `timestamp`, `sessionId` y `version`. **`attachment.sent.turns` es la conversación: no se lee nunca.** Envío y respuesta se unen por la cadena de `parentUuid` (estado guardado con el cursor; una respuesta sin envío es malformada). Traducción: como una línea `assistant`, con `model.raw = sent.model`, `eventId = hash("claude_code", "model_call", came.requestId)` e `initiator = compaction` si `source = compact` (otro `source` → `agent`, y se anota para revisarlo). Una respuesta sin `usage` o abortada sin tokens se descarta. La compactación deja además en el transcript principal `system/compact_boundary` con `compactMetadata.{trigger (manual\|auto), preTokens, postTokens, durationMs}`: no es una llamada y no se envía. La automática va igual (`trigger = auto`). En los datos locales el fichero aparece desde 2.1.339 y solo con `source = compact`; en versiones anteriores sin el fichero el coste de compactar se pierde (rango probado, D104).

| Campo D89 | Regla |
|---|---|
| `initiator` | `subagent` si la línea está en `subagents/agent-*.jsonl`; `compaction` si es una llamada `model_call` con `source = compact` (D107); `user` si es la primera línea `assistant` (por `message.id`) tras una línea `user` con `origin.kind = "human"` sin `isMeta` ni `isCompactSummary` (`peer`, `task-notification` y `coordinator` no son turnos de la persona; una línea `<synthetic>` no consume el turno); `agent` en el resto; nulo en versiones sin `origin` (anteriores a 2.1.304) y en modo `-p` (headless), donde las líneas `user` no llevan `origin` (verificado en 2.1.340), salvo los subagentes y la compactación. Una misma respuesta puede estar en el transcript principal y en uno de `subagents/` (fork que copia el último mensaje del padre) y el servidor se queda con la primera que llega: para que el `initiator` sea estable, el recolector lee en cada pasada, por sesión, el fichero principal antes que los de `subagents/`. Se acepta el caso residual (p. ej. un subagente leído en una pasada anterior a su padre). El estado (turno pendiente, si la sesión trae `origin`) se guarda con el cursor del fichero: el mensaje y su respuesta pueden caer en pasadas distintas |
| `contextLimit` | El transcript no lo trae (ni distingue la variante de 1M, F018): sale de `~/forge/state/claude-context.json`, donde `forge statusline` anota por sesión `context_window.context_window_size` (D173). Sin dato, nulo y el servidor usa `models.context_window` (D107) |
| `effort` | `assistant.effort` (`low`…`max`); ausente → nulo |

En 2.1.30x–2.1.339 un transcript tiene más de 30 tipos de línea (2026-12-08, 64.220 líneas locales). Varios llevan contenido aunque no lo parezca y se ignoran enteros:
- `api-request` y `api-request-blob` (system prompt, definiciones de herramientas, mensajes);
- `last-prompt`, `ai-title`, `queue-operation`;
- `attachment` (`content`, `stdout`);
- `user.toolUseResult`;
- de `model-calls`, `attachment.sent.turns` (la conversación enviada).

Líneas nuevas vistas en 2.1.340 (2026-12-09) que tampoco se leen: `session-owner`, `derived-from` (enlaza la sesión con la anterior por `via: clear \| compact \| subprocess`), `api-request-route`, `api-request-shape`, `data-flow-records`, `atis-latch`, `cost-state` (totales acumulados) y `mode`.

`~/.claude/history.jsonl` son prompts y no se lee nunca.

### Copilot CLI

| Fuente | Ruta | Uso |
|---|---|---|
| `session-store.db` (principal) | `$COPILOT_HOME` o `~/.copilot/session-store.db` | Tabla `assistant_usage_events` (1 fila/llamada) + `sessions` (cwd, repository, branch) |

Abrir **solo lectura** (`file:…?mode=ro`), tolerar WAL/bloqueos (reintentar). Cursor por `assistant_usage_events.id` (INTEGER autoincrement). Si `max(id)` es menor que el cursor (BD recreada), se reinicia el cursor; el dedupe del servidor evita duplicados.

**Esquema verificado** (schema_version 6 en origen; **10** en la CLI 1.0.121, 2026-12-08). La v10 añade a `assistant_usage_events` tres columnas: `output_ttft_ms`, `copilot_usage_model` (siempre NULL) y `event_id`, con índice único `(session_id, event_id)` y solo rellena en filas desde 2026-12-06. En WSL con la CLI 1.0.117 la BD ya es **schema 11** (mismas columnas; 2026-12-10). **Leer por nombre de columna y tolerar columnas ausentes o nuevas.** Una BD de una CLI antigua sin `assistant_usage_events` y con `schema_version < 6` (vista en Windows: schema 4) no guarda uso: el recolector no saca nada y no pausa; con `schema_version ≥ 6` y sin la tabla, formato no reconocido.
- `assistant_usage_events`: `id` PK autoinc, `session_id` → sessions, `turn_index`, `agent_id`, `parent_tool_call_id`, `model`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `reasoning_tokens`, `total_nano_aiu`, `request_multiplier`, `duration_ms`, `time_to_first_token_ms`, `inter_token_latency_ms`, `initiator` (`user|agent|sub-agent|compaction`), `api_endpoint`, `reasoning_effort`, `finish_reason`, `content_filter_triggered`, `token_details_json`, `created_at`.
- `sessions`: `id`, `cwd`, `repository`, `host_type`, `branch`, `summary` (**contenido: no leer**), `created_at`, `updated_at`.
- **Una fila por llamada a la API** (incluye subagentes y compactación) → se puede sumar sin doble conteo. Las llamadas fallidas no generan fila.
- `initiator` es **NULL** en filas de versiones antiguas (en local, todas las anteriores a 2026-07-23): el adaptador lo acepta.
- **Tablas con contenido, nunca se leen**: `turns` (`user_message`, `assistant_response`), `checkpoints` y `search_index` (índice FTS del texto); de `sessions`, `summary`.
- **Cobertura**: `assistant_usage_events` solo existe desde mediados de 2026 (en local, desde 2026-07-14). Las sesiones anteriores están en `session-state/<id>/events.jsonl`, que no guarda el uso por llamada (`assistant.usage` es un evento efímero). No afecta al backfill del mes en curso (D25).
- `/chronicle reindex` reconstruye la BD desde `session-state/`. No está confirmado que recupere `assistant_usage_events`: si la BD se recrea, el histórico de coste anterior puede perderse (el cursor ya trata el caso "BD recreada").
- **`~/.copilot/data.db` es de la app de escritorio de Copilot, no de la CLI, y guarda `github_access_token`: Forge nunca lo abre.**
- Sin poda automática (solo `/session prune` manual). La CLI sincroniza sesiones con la cuenta de GitHub por defecto (`remoteExport`): se explica en Ajustes › Privacidad.
- Los logs locales muestran **OTel configurado por managed settings de la organización** (`exporter=otlp-http`, captura desactivada). Forge no usa el OTel de Copilot CLI, pero matiza D30: ver `progress.md` › Dudas abiertas.
- Las filas se insertan **con la llamada ya terminada** (1742/1742 con `duration_ms` y tokens; ninguna a medias) → basta el cursor por `id`, sin ventana de reposo.
- **Formato (D104).** Estructura esperada: tabla `assistant_usage_events` con `id`, `session_id`, `model`, `input_tokens`, `output_tokens`, `total_nano_aiu` y `created_at`, y tabla `sessions` con `id` y `cwd`; si falta alguna → formato no reconocido. Comprobaciones propias: `input_tokens ≥ cache_read_tokens + cache_write_tokens` y `output_tokens ≥ reasoning_tokens` (se restan, D111) y `total_nano_aiu ≥ 0`. Señal de actividad: `max(sessions.updated_at)` ha avanzado (quien solo use modelos de coste 0 durante 24 h verá un aviso de pausa: no se pierde nada y el primer evento con coste la quita). `Detect`: existe la BD; versión con `copilot --version` (cacheada 1 h). `Tested()` = 1.0.117–1.0.124 (P1.5: 264 filas locales, 0 malformadas).

| Origen | Destino |
|---|---|
| `model` | `model.raw` |
| `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `reasoning_tokens` | `tokens.*` (`cache_write` → `cacheWrite5m`). Nota: `input_tokens` **incluye** cache read/write; el contrato espera input **sin caché** → `tokens.input = input − cache_read − cache_write` (coincide con la facturación en 1739/1742 filas). `output_tokens` **incluye** `reasoning_tokens` (1.074/1.074 filas con razonamiento, 2026-12-09) → `tokens.output = output − reasoning` (D111) |
| `total_nano_aiu` | `reported.credits` = nano / 1e9 — **coste exacto** (USD = nano / 1e11). La conversión se hace aquí: el contrato no conoce el nano AIU |
| `id` | `eventId = hash("copilot_cli", session_id, id)` |
| `created_at`, `session_id`, `duration_ms` | `occurredAt`, `session.externalId`, `durationMs` |
| filas con `total_nano_aiu = 0` (modelos sin coste) | se descartan, como en VS Code (D58) |
| `sessions.cwd/repository` | `context.path`, `context.repo` |
| `branchAt(repo, timestamp)` (D66); fallback `sessions.branch` (es la rama **al empezar** la sesión) | `context.branch` |
| `initiator` (`user`, `agent`, `sub-agent` → `subagent`, `compaction`; NULL → nulo) | `initiator` (D89) |
| `reasoning_effort` | `effort` (D89) |
| — (la BD no guarda versión; solo `events.jsonl`, que no se abre) | `tool.version` = la que detecta `Detect` al leer |
| — | `contextLimit` nulo: la BD no lo guarda y `events.jsonl` (donde está `maxPromptTokens`) no se abre porque lleva mensajes. El servidor usa el último límite visto para el mismo proveedor y modelo (D107) |
| — | `provider.raw = "github-copilot"` |

**Conversión verificada (confianza alta):** 1 AIU = 1 crédito = 0,01 $; 1 AIU = 1e9 nano AIU. Fuentes: [OTEL reference](https://docs.github.com/en/copilot/reference/enterprise-administrators/opentelemetry-reference), [SDK usage & billing](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing) (`totalNanoAiu / 1e9`), [Models and pricing](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing); opencode `packages/ai/src/protocols/shared.ts` (`nanoAiu / 100_000_000_000`); comprobado localmente: `Σ tokenCount × costPerBatch / batchSize == total_nano_aiu` en 1742/1742 filas.

⚠️ **Las tarifas de GitHub cambian y difieren de su tabla publicada** (p. ej. gpt-5.3-codex se facturó a 0,9× la tarifa actual): usar siempre `total_nano_aiu` como coste; **nunca** una tabla de precios fija. `request_multiplier` / `github.copilot.cost` son multiplicadores, **no** dinero. `events.jsonl` (`session.usage_checkpoint`/`shutdown`) son **totales acumulados** que pueden repetirse con `--resume`: no usar como fuente. Además subestiman el coste tras una compactación ([copilot-cli#4351](https://github.com/github/copilot-cli/issues/4351)).

⚠️ Verificar en F1 la conversión `nano_aiu` → créditos con un caso real contrastado con github.com (Ajustes › Copilot).

### Copilot en VS Code

**Verificado en código** (`microsoft/vscode@main/extensions/copilot/`, v0.78; revisado de nuevo en v0.79.0, `7494cf5`, 2026-12-08; el repo `vscode-copilot-chat` está archivado y se movió a VS Code). Hay **dos pipelines OTEL**, pero **solo se activa el del extension host** (D60):

| Pipeline | Settings (scope `application`) | Cubre | Forge |
|---|---|---|---|
| Extension host | `github.copilot.chat.otel.{enabled, exporterType, outfile, captureContent, resourceAttributes…}` | Copilot Chat propio (`service.name=copilot-chat`) | **Activar** |
| Agent Host (proceso aparte) | `chat.agentHost.otel.{enabled, exporterType, outfile, captureContent}` | Sesiones Copilot CLI y agente Claude lanzados desde VS Code (`service.namespace=vscode.agent-host`) | **No activar**: ese uso ya se lee de `session-store.db` y de `~/.claude/projects` |

- Variables de entorno con **precedencia sobre settings**: `COPILOT_OTEL_ENABLED`, `COPILOT_OTEL_FILE_EXPORTER_PATH`, `COPILOT_OTEL_CAPTURE_CONTENT=false`, `OTEL_RESOURCE_ATTRIBUTES`. Si hay `outfile`, `exporterType` se fuerza a `file`.
- Rutas de settings de usuario: macOS `~/Library/Application Support/Code/User/settings.json`, Windows `%APPDATA%\Code\User\settings.json`, Linux `~/.config/Code/User/settings.json`. Edición JSONC preservando comentarios (`tailscale/hujson`) + backup. `outfile` **absoluta** (no expande `~`): `~/forge/telemetry/vscode/copilot-chat.jsonl` expandido (D65). `captureContent` siempre `false`.
- **Tamaño del fichero**: VS Code solo añade y nunca rota. El recolector lo **trunca** cuando lo ha consumido entero, supera 20 MB, lleva 5 min sin escribirse, **no está en pausa y la última pasada no tuvo registros malformados** (D104: si no, un cambio de formato vaciaría el fichero sin haberlo entendido y no hay `resync` posible; en pausa, el fichero crece hasta que llega el arreglo y `doctor` avisa a partir de 200 MB): VS Code escribe en modo *append*, así que tras truncar sigue escribiendo al principio sin perder nada. Comprobar al truncar que el tamaño no cambió desde la última lectura (si cambió, no truncar y reintentar). ✅ En Windows se puede truncar con VS Code abierto y VS Code sigue escribiendo desde el byte 0, sin huecos de bytes nulos (P1.5, 2026-12-10). Lo hace el ejecutor tras guardar una pasada aceptada sin malformados (`collect.SourceCleaner`); con un turno retenido (ver *Turnos* abajo) no se trunca. `doctor` avisa si pasa de 200 MB.
- **Copilot Chat apagado**: si `chat.disableAIFeatures` está a `true` en los settings de usuario, o si en todos los perfiles con estado la clave `chat.setupContext` de `state.vscdb` (`User/globalStorage/` y `User/profiles/*/globalStorage/`, solo lectura) dice que la extensión de chat no está instalada, está desactivada (no solo en un workspace) u oculta, nadie escribe el fichero: `doctor` no lo exige y lo dice en `vscode.telemetry_file` (✓). De esa clave solo se leen esos cuatro booleanos; un campo ausente es desconocido y `doctor` sigue como si estuviera activa. Tampoco cuentan las sesiones de chat anteriores a la carpeta `~/forge/telemetry/vscode/` (anteriores a Forge).

**Formato del fichero** (verificado con fichero real, Copilot Chat 0.77, 2026-12-06): **no es OTLP JSON**. Una línea = un objeto serializado del SDK; en el mismo fichero hay **spans, logs y métricas mezclados**:
- **Span**: tiene `traceId`, `spanId`, `name`, `attributes`, `startTime`/`endTime` como `[seg, nanos]`, `parentSpanContext` (si tiene padre) y `resource._rawAttributes` (lista de pares).
- En 0.78 el `resource` de los spans va como `attributes` (mapa) y el de las métricas como `_rawAttributes` (lista de pares): se leen las dos formas. `service.version` = versión de Copilot Chat.
- El fichero recoge también spans de **otras extensiones** que usan el SDK global (vistos: `csdevkit.*` del C# Dev Kit, con `service.name = copilot-chat`): solo cuentan los spans `chat …` e `invoke_agent …` por nombre.
- **Log**: tiene `hrTime` y `body` (p. ej. `"GenAI inference: <model>"`, `copilot_chat.agent.turn`). ⚠️ **Repite los mismos tokens** que el span `chat` (mismo `gen_ai.response.id`) → **ignorar todos los logs**.
- **Métrica**: ignorar.

**Formato (D104).** Estructura esperada: cada línea es un span, un log o una métrica con la forma de arriba; una línea que no es ninguno de los tres, o un span `chat` sin `gen_ai.usage.*`, es malformada (y cuenta para el umbral). Los logs y las métricas se ignoran sin contar como error. Si cambia el nombre del span `chat`, no hay errores sino silencio: lo detecta la comprobación de fuente activa sin datos. Señal de actividad: líneas de span nuevas (las métricas se escriben aunque no se use el chat y no cuentan). Comprobaciones propias del span `chat`: tokens y `copilot_chat.copilot_usage_nano_aiu` no negativos e `input_tokens ≥ cache_read`.

| Span | Uso |
|---|---|
| `chat <model>` (1 por llamada LLM) | **Única fuente de consumo**: `gen_ai.response.model`, `gen_ai.usage.input_tokens`, `output_tokens`, `cache_read.input_tokens`, `gen_ai.response.id`, `gen_ai.agent.name`, `copilot_chat.chat_session_id` (en llamadas auxiliares: `copilot_chat.parent_chat_session_id`), **`copilot_chat.copilot_usage_nano_aiu`** (coste exacto, misma conversión que Copilot CLI) |
| `invoke_agent <agente>` | **Solo contexto** (lleva totales del turno: no sumar): `github.copilot.git.branch`, `github.copilot.git.commit_sha`. En 0.77 no traía el repositorio (comprobado con fichero real); desde v0.79 el código emite `github.copilot.git.repository`, pero es el repo **activo del control de versiones**, que con varias carpetas puede no ser el del chat → el repo sigue saliendo de la carpeta (ver *Carpeta* abajo) y este atributo solo sirve de contraste |

**Llamadas auxiliares gratuitas:** VS Code hace llamadas propias (título de la sesión, `progressMessages`) con modelos de coste 0 (`copilot_usage_nano_aiu = 0`). No cuestan a Hiberus → **se descartan** (D58). Las *next edit suggestions* (`gen_ai.agent.name = "XtabProvider"`) también emiten spans `chat`, sin `chat_session_id`: ✅ no traen el atributo de nano AIU (P1.5, 0.78): se descartan sin contar como malformadas. Un span `chat` de otro agente sin el atributo es malformado.

**`gen_ai.agent.name` del span `chat` es el nombre interno de la llamada** (debugName), no el agente: `summarizeConversationHistory*` (compactación), `retry-*` (reintento: es otra llamada facturada, se cuenta), `tool/runSubagent-<nombre>` (subagente), `title`, `progressMessages`. **`gen_ai.response.finish_reasons` no es real** (fijo `stop`/`cancelled`/`error`). Los spans de respuestas HTTP fallidas (429, cuota) parecen no cerrarse y no se exportan.

**Lista blanca de atributos (principio 7).** Con `captureContent=false` el OTEL sigue exportando texto en:
- `status.message` de errores y eventos `exception`;
- `copilot_chat.hook_command`;
- `copilot_chat.request.options` (puede llevar `prediction` con código);
- `copilot_chat.file.relative_path` en logs de edición.

El recolector solo lee los atributos de la tabla siguiente.

| Origen | Destino |
|---|---|
| `chat`: modelo, tokens, nano AIU | `model.raw`, `tokens.*` (`input_tokens` = `prompt_tokens`, **incluye la caché** según el código (`chatMLFetcher.ts` L1056-1075) → restar `cache_read` como en Copilot CLI; ✅ confirmado con fichero real en P1.5 (41.505 de entrada con 40.448 de caché). No afecta al coste, que es el nano AIU exacto, solo al catálogo), `reported.credits` = nano / 1e9 |
| `invoke_agent` (mismo trace): rama | `context.branch` |
| carpeta del workspace (ver abajo) → `gitctx` | `context.path`, `context.repo` |
| `chat`: `endTime` / `endTime − startTime` | `occurredAt` / `durationMs` |
| `resource.service.version` (0.78); si no viene, la de la extensión que detecta `Detect` (el `package.json` de `extensions/copilot`, integrado en VS Code, o `github.copilot-chat-*` del marketplace) | `tool.version` |
| `copilot_chat.chat_session_id` | `session.externalId` |
| `copilot_chat.parent_chat_session_id` (llamadas auxiliares) | `session.parentExternalId` (D109); nulo si no viene |
| `traceId` + `spanId` | `eventId = hash("copilot_vscode", traceId, spanId)` |
| `chat`: `gen_ai.agent.name` (nombre interno) y traza | `initiator` (D89): `summarizeConversationHistory*` → `compaction`; `tool/runSubagent-*`, o bajo un `invoke_agent` con `copilot_chat.parent_chat_session_id` → `subagent`; primer `chat` (no `retry-*`) bajo el `invoke_agent` raíz del turno → `user`; resto → `agent` |
| `chat`: `copilot_chat.request.options` → **solo** las claves `reasoning_effort` / `reasoning.effort` | `effort` (D89). El resto del atributo puede llevar código (`prediction`): no se lee |
| `chat`: `copilot_chat.request.max_prompt_tokens` | `contextLimit` (D107): el prompt máximo que Copilot permite para ese modelo, menor que la ventana de models.dev. ✅ Presente en todos los `chat` (P1.5) |
| — | `provider.raw = "github-copilot"` |

**Carpeta (siempre, no solo como fallback):** los spans no traen carpeta ni repo. `chat_session_id` → `<userData>/User/workspaceStorage/<hash>/chatSessions/<chatSessionId>.jsonl` (✅ verificado: el nombre del fichero es el `chat_session_id`) → `workspace.json` del mismo directorio (✅ `{"folder": "file:///…"}`) → `gitctx` da repo (y rama si el span no la trae). Ventanas vacías: `globalStorage/emptyWindowChatSessions` → sin carpeta: aparece en «Horas» como "Sin tarea", en el grupo «sin carpeta». Solo se lee el **nombre de fichero** y `workspace.json`, nunca el contenido de las sesiones.

### Doble conteo entre harnesses (verificado, D60)

Investigado en código (`microsoft/vscode@main`, `@anthropic-ai/claude-agent-sdk`) y **comprobado con una prueba real** (2026-12-06: un "hola" en chat local, sesión Copilot SDK, sesión Claude SDK y `copilot` en la terminal de VS Code, con los dos pipelines OTEL activados). Una misma llamada **puede aparecer en dos fuentes**:

| Caso | Dónde aparece | Fuente que manda | Qué se descarta |
|---|---|---|---|
| Sesiones **Copilot CLI** lanzadas desde VS Code (Agent Host actual; extension host en versiones anteriores, `origin: "vscode"` en `~/.copilot/session-state/<id>/vscode.metadata.json`) | `session-store.db` **y** spans `chat` en el OTEL del Agent Host (✅ comprobado: misma llamada, mismo nano AIU 54.614.700 en ambos; atributo `github.copilot.nano_aiu`, `service.name=github-copilot`) | `session-store.db` (1 fila/llamada con `total_nano_aiu`) | Spans OTEL con `service.name=github-copilot`, bajo un `invoke_agent copilotcli` (`gen_ai.agent.name=copilotcli`) o cuyo `gen_ai.conversation.id` sea una sesión de `session-store.db` |
| **Copilot CLI en una terminal de VS Code** | `session-store.db`; según el código VS Code le pasa `COPILOT_OTEL_FILE_EXPORTER_PATH` y podría escribir también en el OTEL del extension host (en la prueba **no** apareció) | `session-store.db` | Mismo filtro, por seguridad |
| **Agente Claude** de VS Code (Agent Host + Claude Agent SDK, que lanza el `claude` CLI) | `~/.claude/projects` (✅ comprobado: `entrypoint: "sdk-ts"`); en el OTEL del Agent Host solo aparece un span de sesión, **sin uso** | Transcript JSONL (tokens) | — |
| opencode con proveedor `github-copilot` | Solo `opencode.db` (llama a la API directamente) | `opencode.db` | — (no hay solape; consume la misma cuota de Copilot) |

**Quién paga el agente Claude de VS Code** (documentación oficial de VS Code, [*Agent harnesses › Claude*](https://code.visualstudio.com/docs/agents/run/agent-harnesses#_claude), y código `src/vs/platform/agentHost/node/claude/claudeTransportMode.ts` y `claudeSdkOptions.ts`, revisados 2026-12-06). Hay dos modos:

| Modo | Cuándo se usa | Credenciales | Quién paga |
|---|---|---|---|
| `proxy` ("GitHub Copilot subscription") | Se elige un modelo del grupo **Copilot** en el selector; o, si el modelo no indica proveedor, cuando hay sesión de GitHub | Proxy local de VS Code → API de Copilot (el SDK no recibe el nano AIU) | **Copilot** ("Usage is billed through your Copilot subscription") |
| `native` ("Bring your own key") | Se elige un modelo del grupo **Anthropic** en el selector (**aunque haya sesión de GitHub**); o no hay sesión de GitHub pero sí credenciales de Claude | Las **del propio `claude` CLI del usuario**: `ANTHROPIC_API_KEY`, el login de suscripción (`claude login`, en el llavero del SO), `CLAUDE_CODE_OAUTH_TOKEN` (`claude setup-token`) o un proveedor externo (Bedrock, Vertex, gateway) | Quien sea dueño de esa credencial |

Matices:
- La web de VS Code llama a todo el modo `native` "BYOK" ("use a Claude API key or another supported Claude BYOK option"), pero el código confirma que **incluye el login de suscripción** de Claude Code (comentarios: *"a `claude login` credential lives in the macOS keychain"*, *"Reads the user's real `~/.claude` config so subscription models (e.g. Opus) surface"*). No es solo con clave de API.
- Lo que decide el modo es **el modelo elegido**, no tener o no sesión de GitHub: con ambos disponibles, el selector agrupa los modelos en **Anthropic** y **Copilot**.
- En un equipo de Hiberus el `claude` CLI está logueado con **Claude Enterprise**, así que `native` = Claude Enterprise, igual que usar Claude Code en la terminal. Si alguien usara una clave personal, Forge no puede distinguirlo (ocurre igual con Claude Code CLI; se asume).
- VS Code **desactiva** el agente Claude cuando aplican *enterprise-managed settings* de Copilot; si la organización los activa, este caso desaparece.

El transcript no dice el modo. **Pista para distinguirlos** (comprobado en la prueba, modelo del grupo Copilot → modo proxy): la línea del transcript **no tiene `requestId`**. Las llamadas que van directas a Anthropic siempre lo traen (`req_…`). Regla:
- `entrypoint = "sdk-ts"` **sin** `requestId` → `provider.raw = "github-copilot"` (lo paga Copilot; unidades `calculated` a partir de tokens, porque el nano AIU no llega al transcript).
- `entrypoint = "sdk-ts"` **con** `requestId` → `provider.raw = "anthropic"` (modo native: el `claude` CLI usa las credenciales del usuario; en Hiberus, Claude Enterprise).
- Por qué funciona: en `proxy` las peticiones van al proxy local, que no reenvía el `request-id` de Anthropic (✅ comprobado: `requestId` nulo); en `native` el `claude` CLI llama directamente a Anthropic, como en la terminal, donde todas las líneas reales traen `requestId` (✅ 5.457/5.457 llamadas locales, salvo los mensajes `<synthetic>`). Comprobación final, baja prioridad: una sesión `native` (modelo del grupo Anthropic). En P1.5 (VS Code 1.150, 2026-12-10) el selector del agente Claude solo mostraba el grupo **Copilot** (Anthropic se añade con `+`): la sesión salió sin `requestId`, como predice la regla; la `native` sigue pendiente.

✅ Comprobado que no hay uso del Agent Host fuera de `session-store.db` y `~/.claude` en los cuatro casos probados → **no se activa** ese pipeline.

**Remote-WSL / Remote-SSH:** la extensión corre en el **host remoto** (extension kind `workspace`), pero los settings `application` **se heredan del usuario local y no se pueden sobrescribir en remoto** → un `outfile` de Windows no sirve dentro de WSL. Solución: el daemon de la distro WSL (es un dispositivo propio, D14) escribe en `~/.vscode-server/server-env-setup` (script que VS Code Server ejecuta al arrancar) `COPILOT_OTEL_ENABLED=true`, `COPILOT_OTEL_FILE_EXPORTER_PATH=<~/forge/telemetry/vscode/copilot-chat.jsonl de la distro>` y `forge daemon --ensure` (arranca el daemon de la distro al abrir VS Code Remote); como el entorno tiene precedencia sobre settings, el fichero se escribe en WSL y lo lee el daemon de WSL. La carpeta sigue saliendo de `workspaceStorage`, que en Remote-WSL está en el lado Windows: el daemon de la distro lo lee por `/mnt/c/Users/<u>/AppData/Roaming/Code/User/workspaceStorage` y traduce las URIs `vscode-remote://wsl+<distro>/…` (✅ verificado en P1.5: la sesión de Remote-WSL está en el `workspaceStorage` de Windows y el `+` llega codificado, `wsl%2Bubuntu-22.04`) a rutas de la distro; solo las de su propia distro (`WSL_DISTRO_NAME`). El daemon de WSL busca en `/mnt/*/Users/*/AppData/Roaming/Code/User/workspaceStorage`, sin necesidad de saber el usuario de Windows. **Remote-SSH queda fuera del MVP** (D76): el fichero se escribiría en el servidor remoto, que no es un dispositivo Forge; `doctor` avisa si detecta workspaces `ssh-remote`.

**Si `server-env-setup` no se ejecuta en Remote-WSL** (verificación (c) de P1.5): probar las mismas variables en `~/.profile` de la distro; si tampoco llegan al servidor de VS Code, Remote-WSL pasa a estar fuera del MVP como Remote-SSH y `forge doctor` avisa de los workspaces `wsl` (D76). No se busca otra vía en el MVP.

Verificaciones con ficheros reales: (a) ✅ `chat_session_id` = nombre del fichero en `chatSessions`; (b) ✅ forma de cada línea (arriba). (c) ✅ `server-env-setup` se ejecuta al arrancar el servidor de Remote-WSL y sus variables ganan a los settings de Windows: el fichero se escribe en la distro (no hace falta el plan de D76); (d) ✅ `input_tokens` incluye la caché; (e) ✅ el daemon de WSL resuelve la carpeta desde el `workspaceStorage` de Windows. Todas con VS Code 1.150 y Copilot Chat 0.78.0, 2026-12-10.

**Turnos** (comprobado con fichero real): cada turno es una traza y su `invoke_agent` raíz se escribe **después** de sus `chat`. El recolector retiene las llamadas de una traza abierta (el cursor no pasa de la primera; el estado guarda hasta dónde leyó y qué trazas siguen abiertas) hasta que llega la raíz, de donde salen la rama y el `initiator = user`; si la raíz no llega en 30 min (VS Code cerrado a mitad de turno), se emiten sin ella: `initiator` de compactación o subagente si el nombre lo dice, si no `agent`. Un `chat` sin span padre (fuera de un turno) sale con `initiator` nulo salvo compactación o subagente. Señal de actividad: spans con atributos `gen_ai.*` posteriores a la referencia, sin contar los de NES. `Tested()` = 0.78.0 (fixtures de Remote-WSL y de Windows extraídos con `forge debug fixtures`, que solo copia la lista blanca).

### opencode v2 (`@opencode/cli` 2.x)

**OpenAI con ChatGPT (issue #1).** La [prueba de OpenCode 2.5.1](../research/harness-probes.md#opencode-con-chatgpt-y-validación-de-ingesta-paquete-6) confirma `$.model.providerID = openai`. La migración `0017_codex_channels` vincula `opencode + openai` a la suscripción ChatGPT. La traducción genérica ya separa los tokens correctamente. Conserva el coste 0 reportado en estas muestras y deja los créditos nulos. La valoración usa los tokens a tarifa API incluso si la fuente reporta un coste positivo. El filtro por pareja tampoco distingue otra forma de autenticación que use el mismo identificador.

**Verificado** en código (`anomalyco/opencode` tags `v2.4.4`, `v1.18.35`; revisado de nuevo en `v2.4.6`, 2026-12-08) y en una BD local v2.3.0 (solo esquema y números). Ningún lector de terceros (ccusage, opencode-usage, toktrail) lee las tablas v2.

**Cambios a tener en cuenta (v2.4.6):**
- **`session_part` desde v2.4.0.** El contenido del mensaje (texto, razonamiento, herramientas) pasa de `$.content` a filas de `session_part`; las filas antiguas solo se mueven al reescribirse. Tokens, coste, modelo y tiempos siguen en `session_message.data`, así que la consulta de consumo no cambia. Cualquier lectura de partes debe aceptar las dos formas.
- **Gasto sin fila de mensaje.** La generación de títulos y `generate` suman a `session_v2.cost` y `tokens_*`, pero no crean `session_message` (`C/session/title.ts`, `C/session/generate.ts`). Medido en una BD real (2026-12-09): 78 de 187 sesiones difieren de la suma de sus mensajes, pero solo en el 0,05 % del coste (0,04 $ de 81,39 $), y nunca hacia abajo. **No se recupera** (D101).
- **Tokens de contexto, no facturados**, en respuestas multi-iteración de Anthropic y en Google (`C/session/usage.ts`): `$.cost` sí es el facturado. Si `cost` es 0 y se valora por tokens (D29), esas llamadas salen por debajo.
- **Un *revert* borra mensajes** (`session_message` con `seq` ≥ el punto de revert). Lo ya ingerido se conserva en el servidor; un backfill tardío no lo verá.
- El plugin de toast usa la API de plugins **v2** (sonda `opencode plugin`, 2.4.3): una carpeta `~/.config/opencode/plugins/forge/` con `tui.js` que exporta `{id, setup(ctx)}`; el toast es `ctx.ui.toast.show({title, message, variant})` y los eventos llegan por `ctx.data.on(tipo, fn)`. Un plugin solo con JS no importa `@opencode/plugin`; los plugins v1 (`@opencode-ai/plugin`) no cargan en v2.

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
| `$.cost` (USD; prioriza el coste reportado por el proveedor) | `reported.costUsd` **tal cual, también si es 0** (el servidor decide: si es 0 en una suscripción de pago por uso valora con `fallback_price_provider`, D29). Si `providerID = github-copilot` y `cost > 0`: además `reported.credits = cost × 100`. Con `cost = 0` (versiones antiguas: tokens y coste 0, comprobado 2026-12-09) no se envían créditos y el servidor los calcula por tokens (D101). Con LiteLLM, `cost` = tokens × el precio de la configuración global de opencode (D101) |
| `$.time.completed` (compactación: `$.time.created`, no guarda `completed`; sonda 2.4.3) | `occurredAt`; `durationMs` = `completed − created` (nulo en compactación) |
| `session_v2.directory` (+ `project.worktree`) | `context.path` → `gitctx` |
| `session_message.id` | `eventId = hash("opencode", id)` |
| `session_message.session_id` | `session.externalId` |
| `session_v2.parent_id` de esa sesión | `session.parentExternalId` (D109); nulo en sesiones raíz |
| `session_v2.version` (versión de opencode al crear la sesión) | `tool.version` |
| `type = 'compaction'` → `compaction`; sesión con `parent_id` → `subagent`; primera fila `assistant` tras una fila `user` de una sesión raíz → `user`; resto → `agent` | `initiator` (D89). «Tras» = la fila anterior de la sesión entre `user`, `synthetic`, `assistant` y `compaction`; las de estado (`idle`, `agent-switched`, `system`, `shell`) no cuentan. Las filas `user` de sesiones hijas las envía el subagente, no la persona. Los avisos inyectados (trabajos en segundo plano, fin de un subagente) son filas `synthetic`: la llamada que sigue es `agent` (sonda 2.5.0, D113). Una fila `user` con `$.metadata.automation` la escribe una automatización de opencode, no la persona: la llamada que sigue es `agent` (solo se mira el tipo JSON) |
| `$.model.variant` (`low`, `high`…; `default` → nulo) | `effort` (D89) |
| — | `contextLimit` nulo: opencode toma el límite de models.dev, el mismo que usa el servidor (D107) |
| `$.content`, `$.summary` (texto del resumen en `compaction`), `$.error`, `$.text` | **nunca seleccionar** (texto) |

**Lectura incremental:**
- Filas que se actualizan durante el streaming → solo **completadas**: `$.time.completed IS NOT NULL` (o `$.status IN ('completed','failed')` en compactación). Filas abandonadas sin completar y sin tokens → descartar tras 24 h.
- Filas completadas **sin `$.tokens` ni `$.cost`** (error del proveedor o llamada abortada antes de responder; 10 de 5.465 en la BD local, `finish = error`) no son un consumo: se ignoran sin contarlas como malformadas.
- **Cursor por BD** (P1.4c): `FileCursor` por ruta con la identidad del fichero (si la BD se recrea, se relee desde `since`) y, en su estado, una **marca de agua de `time_updated`** con los `id` leídos en ese milisegundo. Cada pasada consulta por `time_created` (indexado) desde la marca de agua **menos 24 h** y solo emite las filas con `time_updated` posterior (o igual y aún no leídas): una fila que se completa tarde se recoge, y cada llamada sale una sola vez (si no, cada pasada reenviaría las 24 h anteriores y la comprobación de fuente activa sin datos, D104, no vería nunca una pasada vacía). Verificado: `time_updated ≥ $.time.completed` en 5.455 de 5.455 llamadas. Una reescritura de la fila (migración de `session_part`) la vuelve a emitir con el mismo `eventId`: la cola y el servidor deduplican.
- BD en **WAL** (`busy_timeout=5000`): abrir `mode=ro` (no `immutable`), `busy_timeout` propio, transacciones cortas (la BD puede pesar >1 GB).
- Subagentes en sesiones hijas (`parent_id`): contar por mensaje, **nunca** sumar totales de sesión.
- Comprobado en BD local (2026-12): la fila `assistant` se crea al empezar con 0 tokens y `time.completed` nulo y se actualiza al terminar (5 filas abandonadas así en 6.853) → el filtro de completitud es imprescindible.
- En la misma BD conviven canales que paga Hiberus (`litellm`) y otros que no (`zai-coding-plan`, `opencode-go`…) → se descartan en local salvo que estén mapeados (D58). En `litellm`, el coste depende de que la máquina tenga los precios en la configuración global de opencode (`provider.litellm.models.<m>.cost`): con ella, todas las llamadas con tokens traen coste (4.528/4.528, 2026-12-09); en una máquina sin ella salieron 1.357/5.276 a 0 y se valoran con el respaldo D29. `forge doctor` avisa de modelos de LiteLLM sin precio (D101). Lee la configuración global (`~/.config/opencode/opencode.json` o `.jsonc`; `OPENCODE_CONFIG` si está definida) con lista blanca: **solo** los nombres de modelo y su `cost` bajo `provider.litellm.models`; nunca `options`, `apiKey` ni otras claves, y no se vuelca en logs ni errores. Test con fixture que lleva una `apiKey`.

Consulta de partida (la del recolector, en `collect/opencode/query.go`, añade `time_updated`, `$.time.created`, `$.model.variant`, la versión de la sesión y el tipo de la fila anterior para el `initiator`):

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

**Formato (D104).** Estructura esperada: tablas `session_message` (con `id`, `session_id`, `type`, `seq`, `time_created`, `time_updated`, `data`) y `session_v2` (con `id`, `directory`, `parent_id`, `version`), o `session` y `message` de v1 si no hay `session_v2`; si faltan → formato no reconocido. Una BD sin ninguna tabla (recién creada) no se lee aún. La consulta filtra por `$.time.completed`: si opencode renombra esa ruta, devuelve 0 filas **sin error**, y lo detecta la comprobación de fuente activa sin datos (test con fixture). Comprobaciones propias: `$.cost ≥ 0`; sin `$.model.providerID` o `$.model.id` → malformada; con `$.tokens` pero sin `input` u `output` (o con decimales) → malformada. Señal de actividad: filas `session_message` nuevas de tipo `user` (por `time_created`, sin leer `data`). `Detect` da la versión de la sesión creada más recientemente (`session_v2.version`), sin lanzar el binario. `Tested()` = 1.15.13–2.4.3: sesiones de las sondas de 2.4.3 extraídas con `forge debug fixtures` (en opencode escribe un script SQL por BD con solo la lista blanca) y casos escritos a mano con la estructura de 2.4.3 y de v1 (1.15.13), sin datos de trabajo real.

**BD solo v1** (sin `session_v2`): `message.data` con `$.providerID`, `$.modelID`, `$.variant`, `$.tokens{…}`, `$.cost`, `$.time.completed`, `$.path.cwd`; la compactación es un `assistant` con `$.summary = true` (solo se mira el tipo JSON: en las filas `user`, `$.summary` es el resumen) o `$.mode = 'compaction'`; el turno, por el `$.role` del mensaje anterior. Si existen ambas, solo se lee v2 (importó v1 conservando los `id`). Almacenamiento JSON pre-1.2 (`<data>/storage/…`): no soportado salvo que aparezca en el equipo.

⚠️ **opencode no guarda la rama.** Se obtiene con `gitctx.branchAt(repo, time.completed)` desde el reflog (D66): exacta también en backfill y lecturas tardías.

### Codex · diseño del recolector (issue #1, paquete 2)

**Canales de ingesta.** La migración `0017_codex_channels` vincula `codex + openai` a ChatGPT y `codex + vscode-proxy` a Copilot. La [valoración](06-valuation.md) utiliza la tarifa API para ChatGPT y calcula créditos para Copilot. El daemon aplica el filtro común de canales (D58). Los demás proveedores de Codex solo aportan un contador local por canal que viaja en el heartbeat. La decisión depende de la pareja, sin distinguir tipo de cuenta ni autenticación. Quien use otra vía de acceso que produzca la misma pareja también entrará en el canal.

Desplegar primero el servidor y comprobar `GET /v1/ingest/channels` antes de activar la versión del CLI con Codex. El daemon refresca la lista cada 15 minutos y conserva la anterior si falla la petición. Si ya descartó llamadas con la lista antigua, esperar a que reciba la nueva y ejecutar `forge resync --tool codex --since AAAA-MM-DD` desde el primer día afectado. Los identificadores se mantienen en la relectura.

Alcance comprobado en [las sondas de Windows](../research/harness-probes.md#codex--semántica-y-lectura-concurrente-paquete-2). La interfaz de origen no forma parte de la identidad. El [adaptador Go](../../cli/internal/collect/codex) lee los rollouts JSONL de `sessions/` y `archived_sessions/`, incluidos los comprimidos con Zstandard, bajo `CODEX_HOME` o `~/.codex`.

**[Chat nativo de VS Code](../research/harness-probes.md#chat-nativo-de-vs-code-con-codex-paquete-5).** Agent Host con ChatGPT comparte lector y canal con Desktop, CLI y extensión. Con destino Codex y modelos de Copilot, el proveedor del turno es `vscode-proxy`. Forge ingiere sus tokens con `reported.credits` y `reported.costUsd` nulos. El recolector de Copilot conserva sus propias reglas para los spans de chat con consumo. El nombre del modelo, la hora y los tokens no bastan para identificar una misma llamada en las dos fuentes.

**Unidad e identidad.** Una llamada es un `token_usage_record` con medidas en `payload.usage`. Aplicar D110 con `eventId = hash("codex", response_id)` y el separador común. No usar la ruta, el turno ni el hilo contenedor. Si falta `response_id`, contar el registro como malformado. Las líneas `event_msg.token_count`, los acumulados de turno e hilo y la copia en `compacted.latest_token_usage_record` no producen eventos.

| Metadato permitido | Traducción a UsageEvent v1 |
|---|---|
| `session_meta` | `tool.kind = codex`, `tool.version` desde `cli_version`, proveedor inicial desde `model_provider`. No inferir el proveedor por el modelo ni el acceso por `source`. |
| `event_msg.thread_settings_applied` | Desde la revisión 2, actualizar el proveedor con `payload.thread_settings.model_provider_id` si es no vacío y `payload.thread_id` corresponde al dueño. Fijar `provider.raw` al recibir el primer contexto o consumo de cada turno. Conservar en el cursor el proveedor vigente y el de cada turno abierto para evitar reasignaciones al emitir llamadas pendientes. |
| `token_usage_record` | `occurredAt` desde el `timestamp` exterior y `session.externalId` desde `payload.thread_id`. Usar `payload.model` o `turn_context.model` del mismo `turn_id`, incluso si llega después. Nunca heredar el último modelo conocido de otro turno. |
| `usage` | `cacheRead = cached_input_tokens`, `input = input_tokens − cacheRead − cache_write_input_tokens`, `reasoning = reasoning_output_tokens`, `output = output_tokens − reasoning`. Si falta alguno de los desgloses, usar 0. La lectura y la escritura de caché juntas deben caber en la entrada. Comprobar enteros no negativos, subconjuntos y, si consta, `total_tokens = input_tokens + output_tokens`. |
| Escritura de caché | Desde la revisión 3, si el proveedor **del turno** es `vscode-proxy`, agrupar `cache_write_input_tokens` en `cacheWrite5m` como en Copilot CLI y dejar `cacheWrite1h` en 0. La duración real se desconoce. Para los demás proveedores se mantiene D104 ante una escritura positiva sin semántica verificada. |
| `turn_context` | Contexto de trabajo por turno con el tratamiento común de rutas y Git. Para `effort`, usar solo los valores del contrato. `xhigh` no equivale automáticamente a `max`. Sin equivalencia conocida, nulo. |
| `session_meta.thread_source = subagent` | `session.parentExternalId` desde `source.subagent.thread_spawn.parent_thread_id` (D109). Una bifurcación (`forked_from_id`) y una revisión interna (`guardian_review`) no prueban esa relación. |

**Iniciador (D89).** Primero resolver `compacted.compaction_response_id` contra el `response_id` de la llamada, que pasa a `compaction`. La marca por sí sola no acredita consumo. Para las demás llamadas de un hilo hijo usar `subagent`. En el hilo raíz, `event_msg.task_started` aporta `turn_id` y `turn_attribution.turn_trigger`. Con `composer` o `edit_user_message`, la primera llamada ordinaria del turno es `user` y las siguientes son `agent`. Una compactación inicial no consume ese primer turno. En `exec` y disparadores sin evidencia de intervención humana, dejar nulo el origen dudoso. No leer mensajes, instrucciones, historial de reemplazo ni credenciales.

**Cambios de conversación y repositorio.** [Evidencia del paquete 2B](../research/harness-probes.md#codex--ciclo-de-vida-paquete-2b). La identidad de D114 incluye instante, hilo, proveedor y contexto. Si la primera versión enviada es incorrecta, repetir el mismo identificador no corrige esos campos.

- Procesar **cada archivo** de ambas carpetas, incluso si hay varios para un mismo hilo tras una edición. La primera cabecera `session_meta` identifica al dueño. En `legacy` puede haber más cabeceras dentro de la copia, incluidas las de varios antecesores. En `paginated` se observan referencias al historial y registros propios. No recorrer la historia referenciada ni extraer su contenido.
- En una bifurcación, emitir únicamente registros cuyo `thread_id` sea el del dueño. Los heredados conservan el identificador de respuesta pero tienen fechas reescritas. Ignorarlos aunque se lea primero la copia. Si solo sobrevive la copia, el diagnóstico de relectura puede contar respuestas sin original. No inventar la fecha ni recuperar llamadas borradas desde el texto. Una bifurcación no es un subagente. Sin prueba de bifurcación, una identidad de hilo inesperada requiere diagnóstico.
- Usar el `cwd` de `turn_context` por `turn_id` y la hora original de cada respuesta. El título, el proyecto visual de Codex, la carpeta inicial y las raíces adicionales no sustituyen ese contexto. No repartir un consumo entre raíces. Sin directorio o repo verificable, conservar solo los datos disponibles. La desaparición de una ruta antes de la primera lectura puede impedir reconstruir la imputación. No reasignar al proyecto actual.
- Aplicar `gitctx` y `BranchAt` al directorio del turno (D66). Un worktree puede empezar sin rama, cambiarla y desaparecer. No usar la rama inicial de `session_meta.git` para todas las llamadas. Si una ruta se recrea, invalidar información Git obsoleta al detectar el cambio y no inferir la rama antigua de la actual.
- Reintentos, ediciones e interrupciones no anulan consumo ya realizado. Contar solo llamadas con medidas propias, sin estimar las ausentes. El archivado, el cambio de nombre y el borrado en origen no solicitan eliminar eventos de Forge.

**Lectura mientras Codex escribe.** Las pruebas de Go reproducen el corte entre pasadas, el archivado con el descriptor abierto y los fallos de lectura. El ejecutor común confirma los eventos y el cursor en la misma transacción.

- Abrir en solo lectura, sin bloqueo exclusivo. En Windows compartir lectura, escritura y borrado para permitir el archivado con el lector abierto. Verificar el comportamiento del descriptor real de Go. Mantener el tratamiento común de identidad y estado de `FileCursor`.
- Acotar cada pasada al tamaño inicial obtenido del descriptor abierto. Procesar solo líneas con LF. No decodificar una cola parcial ni avanzar sobre ella aunque parezca JSON válido. Si el fichero se acorta durante la lectura, se pierde acceso o la descompresión falla, descartar la pasada y reintentar sin confirmar el cursor. Una sustitución obliga a empezar desde cero con el estado del parser limpio.
- Guardar en el cursor los metadatos pendientes de una marca `compacted` o del contexto. Con el contexto disponible, la siguiente llamada del turno o la marca de compactación resuelven la anterior. También cierran las llamadas el fin de turno, el aborto, el fin de archivo comprimido validado o 30 minutos sin cambios en el archivo. Una lectura sin novedades por sí sola no cierra un turno. Una línea truncada nunca es una llamada cerrada.
- Validar íntegramente el flujo comprimido antes de aceptar sus resultados. No trasladar un offset de texto a bytes comprimidos. Ante archivo movido, comprimido o releído, D110 mantiene la identidad.

### Kiro (fase posterior)

Solo créditos por interacción (sin tokens). `tokens` a cero, `estimated=true`, `reported.credits`. Fuentes a investigar: `~/.kiro/sessions/cli/*.json`, `/usage`.

---

## ACL de Redmine (servidor)

Autenticación: **clave de acceso a la API personal** de cada persona (`X-Redmine-API-Key`), cifrada en BD (D18). Forge actúa como esa persona. Un **401** marca la clave como inválida (`credentials.invalid_at`, contador de Ajustes y «Forge no puede enviar tus horas a Redmine.») y no se vuelve a usar hasta guardar otra; para leer las horas de un proyecto (D52) se prueba la clave del siguiente miembro.

**Cuándo y cuánto (D146)**: `catalog.syncRedmine` cada hora, al arrancar el worker, con «Sincronizar» y al guardar una clave. Lee con cada clave sus proyectos visibles (candidatos, D147) y, de cada proyecto del catálogo no archivado, con la clave de un miembro si la hay (si no, de cualquiera que lo vea): miembros, tareas y las horas del mes actual y el anterior. Un 403/404 de un proyecto pasa a la siguiente clave; si ninguna lo ve, no se toca nada de ese proyecto. Peticiones en serie; 429/503 con `Retry-After` ≤ 30 s → espera y repite una vez; otro fallo corta la pasada (reintenta pg-boss). Si una tarea no trae `status.is_closed` (Redmine < 5.1, como la instancia de Hiberus), el estado cerrado sale de `GET /issue_statuses.json`, que se pide una vez por pasada y clave; en esa lista la instancia solo pone `is_closed: true` en los cerrados, y un estado sin la clave está abierto.

**Paginación**: todo listado se recorre entero (`offset` y `limit=100` hasta `total_count`). Solo se marca algo como borrado o desaparecido (`deleted_at`, tareas, miembros, D119) si la lectura de ese rango terminó completa; una lectura a medias no borra nada. En GitHub igual: `per_page=100` y cursores de GraphQL hasta el final.

| Redmine | Dominio | Notas |
|---|---|---|
| `GET /users/current.json` | `persons.redmine_user_id` | Al guardar la clave: la valida, exige que `mail` coincida con el email de Keycloak (si no, 422; si Redmine no lo devuelve porque la cuenta tiene «Ocultar mi dirección de correo», 422 que explica cómo desmarcarlo) y fija el usuario Redmine de la persona; cambiar a otro usuario con entradas ya enviadas → 409 (D120) |
| `GET /projects.json` (los visibles por la persona) | candidatos de `Project` con `ExternalRef(redmine, project, id)` | Prerrellenan el catálogo (D23); un manager les asigna uno de los clientes de Forge y los da de alta. Redmine no aporta el cliente (D86). Cada proyecto Redmine es independiente y se lee sin sus hijos (D80). Del listado se guardan `status` (≠ 1 → cerrado) y `parent`: un proyecto con hijos o cerrado no se ofrece como candidato (D149) |
| `GET /projects/{id}/memberships.json` | `project_members` | Elección de la clave con la que leer las horas del proyecto (D52) y tareas que se sugieren a cada persona en «Horas». Copia: el miembro que ya no aparece se borra (D119) |
| `GET /issues.json?project_id=…&set_filter=1&f[]=subproject_id&op[subproject_id]=!*&f[]=status_id&op[status_id]=*` | `ChargeCode` con `ExternalRef(redmine, issue, id)`, estado, asignado y **horas estimadas** (`estimated_hours`, D90) | Abiertas **y cerradas** (para detectar cierres, D67). Las tareas Redmine son **partidas**, no work items (D46). La que deja de aparecer se consulta con `GET /issues/{id}.json`: 404 → borrada; en otro proyecto del catálogo → movida; en uno fuera → `unknown_project`. Borrada o cerrada → fuera del selector y sus work items con `charge_code_error` (D119) |
| `GET /time_entries.json?<fechas>&f[]=user_id&op[user_id]==&v[user_id][]=me` | horas ya imputadas (aviso de jornada); en cada pasada, los últimos 60 días de cada clave → `external_projects.last_hours_on` (candidatos con horas recientes, D148) | Solo lectura |
| `GET /time_entries.json?project_id=…&<fechas>&f[]=subproject_id&op[subproject_id]=!*` | horas de **todo el proyecto** → `project_time_entries` (D52) | Con la clave de cualquier miembro con *Ver tiempo dedicado* (verificado en la instancia); upsert por id Redmine; entradas desaparecidas → `deleted_at` |
| `TimeEntry` de una tarea-día confirmada | `POST /time_entries.json` (`issue_id`, `spent_on`, `hours`, `comments`); `PUT`/`DELETE /time_entries/{id}.json` al reabrir y reconfirmar | Sin `activity_id`: Redmine pone la actividad predeterminada de la instancia (D87). El `PUT` no envía actividad, para no pisar la que la persona haya cambiado en Redmine. 401 → clave inválida; 403, 404 al crear y 422 (`{"errors": [...]}`, cuyo texto se guarda como motivo) → rechazada; 404 en `PUT`/`DELETE` → la entrada ya no existe; el resto, transitorio (D160) |
| `GET /time_entries.json?<fechas del día>&f[]=user_id&op[user_id]==&v[user_id][]=me` | entradas de la persona ese día, antes de enviar | Reconciliación (D70): del comentario solo se mira si empieza por `[Forge]`; no se guarda ni sale del adaptador |

Filtros de horas: la instancia de Hiberus ignora `from`/`to`, `spent_on=><…` y `user_id` sueltos (devuelve todas las horas visibles) y solo respeta la sintaxis de consultas de Redmine; `<fechas>` es `set_filter=1&f[]=spent_on&op[spent_on]=><&v[spent_on][]=desde&v[spent_on][]=hasta`. `project_id` suelto sí se respeta. Además, el adaptador descarta lo que llegue fuera de la ventana pedida (comprobado con `curl` el 2026-12-11).

Subproyectos y estados (sonda del 2026-12-14, `docs/research/redmine-probes.md`): la instancia tiene proyectos con hijos y, por defecto, un proyecto incluye las tareas y horas de sus hijos; también ignora `subproject_id` y `status_id` sueltos. Por eso tareas y horas se piden con `f[]=subproject_id&op[subproject_id]=!*` (y las tareas con `f[]=status_id&op[status_id]=*`), y el adaptador descarta lo que llegue de otro proyecto. Sin esto, un padre del catálogo arrastraría las tareas de sus hijos (que «saltarían» de proyecto en cada pasada) y sus horas se contarían dos veces.

`comments` de la entrada: `"[Forge] #56 Cambiar color botón X; #57 …"` (títulos de work items — metadatos de GitHub, no contenido de prompts), recortado a 255 caracteres.

**Reconciliación (D70).** `POST` no es idempotente. Forge guarda el id de cada entrada creada (`time_entry_exports`); cada envío lee antes las entradas de esa persona y día y, si una fila aún no tiene id (p. ej. un `POST` que falló sin respuesta), adopta la que tenga prefijo `[Forge]` y la misma tarea y no sea ya de otra fila. Transiciones de cada fila en `05` § Envío a Redmine (D160). Al reabrir y reconfirmar un día, Forge actualiza o borra **solo** las entradas que creó; nunca toca las que la persona haya creado a mano en Redmine.

## ACL de GitHub (servidor)

GitHub App de la organización (D17/D28), en `integrations/github`: JWT de la App (RS256) → token de la instalación de la organización (`GET /orgs/{org}/installation`, `POST /app/installations/{id}/access_tokens`, se renueva 5 min antes de caducar) → REST (repos) y GraphQL (issues). Sin Octokit: `fetch` + Zod como el resto de ACL. **Webhooks (D121)**: `POST /webhooks/github` comprueba la firma HMAC, se deduplican por `X-GitHub-Delivery` (`webhook_deliveries`, 7 días) y solo encolan la relectura del recurso (`catalog.githubSignal`, último estado), así que el orden y la repetición no importan; la sincronización periódica (`catalog.syncGithub`, cada 15 min, D151) cubre los perdidos. Excepción: `create` no trae fecha; la de creación de la rama es la de llegada del aviso, se guarda en `branches` solo si no existe (D122) y el aviso relee al momento las issues abiertas del repo para ver su vínculo (F027, D151). En GraphQL solo `NOT_FOUND` se trata como «no existe»; cualquier otro error (p. ej. `FORBIDDEN` en `projectItems`) corta la pasada, para no vaciar el campo «Redmine» por un permiso. Permisos: *Issues: read*, *Pull requests: read & write* (comentario), *Contents: read* (leer ramas; *write* solo cuando llegue `forge branch`, backlog D69), *Metadata: read*, organización *Projects: read* (solo se lee el campo "Redmine", D67), *Checks: read* y *Actions: read* (CI de las PRs, D90). Webhooks: `issues`, `pull_request`, `create` (rama), `projects_v2_item`, `pull_request_review`, `check_suite`, `workflow_run`.

| GitHub | Dominio |
|---|---|
| Issue | `WorkItem` (`ExternalRef(github, issue, owner/repo#n)`, título, estado, repo) |
| Repo: `id`; webhooks `repository.renamed` / `repository.transferred` y sincronización periódica | `repositories.github_id`; nombre nuevo en `canonical` y el viejo en `aliases` (D118). `repository.default_branch` de cualquier payload → `default_branch` (rama de integración, D75) |
| `issues.transferred` (`changes.new_issue`, `changes.new_repository`) | Mismo `WorkItem` con repo y número nuevos; la referencia vieja queda como alias en `external_refs` (`github`, `issue`, `<github_id del repo>#<número>`, D118): un uso en `56-…` del repo viejo sigue llevando a la misma issue. Destino fuera de la App → como borrada. Si la sincronización ya había creado el destino, no se fusionan: el origen se marca borrado |
| `issues.deleted` | `work_items.deleted_at`; sus usos siguen imputados (D118) |
| Rama vinculada a issue (`linkedBranches` GraphQL) | `WorkItem.branches[]` — **vínculo oficial** (D47). Los vínculos no se borran: si la rama cambia de nombre, se añade el nuevo (D118) |
| Número de issue al principio del nombre de la rama, con prefijo opcional (`56-…`, `feat/56-…`; nunca en `release/*`) | pista de `WorkItem` (fallback) |
| PR | `ChangeRequest` (rama head y su creación, rama base, estado, fechas, issues que cierra `closingIssuesReferences`). Solo PRs creadas tras instalar Forge: sin importar historial (D75) |
| Issue: tipo (`issueType`, webhook `typed`), `labels`, `stateReason`, `closed_at`; eventos `reopened` de la *timeline* | Tipo, etiquetas y cierre del `WorkItem` (D90, D93); reaperturas en `work_item_events` (D121) |
| PR: `additions`, `deletions`, `changed_files`, `commits` (de `GET /pulls/{n}`, no del listado), `draft` y `ready_for_review`, `merged` | Tamaño y etapas del `ChangeRequest` (D90) |
| Revisiones: `GET /pulls/{n}/reviews` → `state`, `user.type`, `submitted_at`, `commit_id` | `change_request_reviews`; **ronda** = `commit_id` distinto con alguna revisión de `user.type = User` (bots fuera, también `copilot-pull-request-reviewer[bot]`). Cuerpos de revisión: nunca |
| CI: `check_suite` / `workflow_run` completados (`conclusion`, `run_attempt`) por **SHA de la head** (`pull_requests[]` puede llegar vacío) | `change_request_checks`: en rojo antes del merge = alguna `failure` o `timed_out` en cualquier head de la PR; re-run = `run_attempt > 1`. Se excluye el check de Copilot y no cuentan `action_required`, `skipped` ni `neutral` |
| Campo numérico "Redmine" del Project = id de la tarea Redmine | `WorkItem.chargeCodeId` (D67) |
| PR por GraphQL (`pullRequests` ordenadas por `UPDATED_AT` y `pullRequest(number)`): `state`, `isDraft`, fechas, `headRefName`/`baseRefName`/`headRefOid`, tamaño, `closingIssuesReferences`, `reviews` (`id`, `state`, `submittedAt`, `commit.oid`, `author.__typename`) y el primer `ReadyForReviewEvent` | `change_requests` (D175: `MERGED` → `merged`, `CLOSED` → `closed`, `OPEN` → `draft` u `open`), `change_request_work_items`, `change_request_reviews` (sin las `PENDING`; humano = `__typename` `User`). Webhooks `pull_request` y `pull_request_review` releen la PR (D121) |
| CI de un SHA: `GET /commits/{sha}/check-suites` (las de apps que no son Actions), `GET /actions/runs?head_sha=` y, para un run relanzado, `GET /actions/runs/{id}/attempts/{n}` de los intentos anteriores (el listado solo da el último) | `change_request_checks` de cada PR con esa head (por SHA o, si aún no se releyó, abierta con esa rama). Webhooks `check_suite` y `workflow_run` con `action = completed` releen el SHA. Sin Actions en el repo (404): sin CI. Fuera Copilot (app `copilot*` y runs `dynamic`), lo que no ha terminado, `display_title` y el mensaje del commit |
| Repo: `visibility` (REST y GraphQL; sin ella, `private: true` → privado) | `repositories.visibility`; en los públicos no se comenta (D177) |
| `ChangeRequestCostSummary` (dominio) | comentario PR con marcador `<!-- forge:pr-cost -->` (upsert, no duplicar): `POST /issues/{n}/comments`, `PATCH /issues/comments/{id}` (404 → se busca por el marcador o se crea) y `GET /issues/{n}/comments` para buscarlo entre los de bots |

**Campo "Redmine"** (D67): campo de tipo **número** llamado `Redmine` en cada GitHub Project (convención; no se configura por proyecto). Quien crea o triagea la issue escribe el id de la tarea Redmine (`4521`). Forge no escribe en Projects:
1. Webhook `projects_v2_item` **y** sync periódico → leer el valor del campo `Redmine` del item. El webhook está en *public preview*, la doc solo indica disponibilidad `organization` y su payload de `edited` trae el id del campo, no el valor: se relee por GraphQL (`fieldValueByName`) y el sync periódico es imprescindible.
2. Buscar `ChargeCode` con `ExternalRef(redmine, issue, 4521)`. Existe, abierta y de un proyecto del catálogo → `WorkItem.chargeCodeId` → `attribution.recompute`. El valor se guarda tal cual en `work_items.charge_code_ref`; solo se vuelve a resolver si cambia.
3. No está en el catálogo → se consulta una vez a Redmine para dar el motivo (D153): `not_found` o `unknown_project` (o se da de alta la partida si su proyecto ya está en el catálogo). Cerrada o borrada → se enlaza con `closed`/`not_found` y la imputación la salta (D150). En todos los casos, aviso en «Horas» de quien trabajó en la issue y en `/admin/health` (P2.4). Cada pasada enlaza sola las que ya casan.
4. Issue en varios Projects con valores distintos → no se enlaza y aviso (resultado determinista).

## ACL de precios y tipos de cambio

- **models.dev** (`https://models.dev/api.json`, `integrations/modelsdev`): por cada `providers[p].models[m]` → `CatalogModel` (nombre, `open_weights`, `limit.context`, `canonical_model_id` si lo declara) y, si trae `cost`, `PriceVersion(provider, model, components, validFrom)` con `cost.{input,output,cache_read,cache_write,reasoning,context_over_200k,tiers}` en USD/1M tokens. Una entrada sin la forma esperada se descarta y se cuenta; un fichero sin ningún modelo reconocible es un error. Solo se inserta versión nueva si cambia algún componente; vale desde el día de la sincronización que lo ve (D137). Los modelos se guardan en `catalog_models` con su clave normalizada y su canónico para la coincidencia automática de alias (D139).
- **BCE** (`integrations/ecb`): `eurofxref-hist-90d.xml` cada día (cubre también los huecos de un servidor parado hasta ~80 días) → un `FxRate(USD→EUR, date)` por día, `1 / rate` con 6 decimales. Fines de semana, festivos y hoy antes de que publique: el último publicado, marcado `carried`, que el publicado sustituye al llegar (D137). La valoración no usa las filas `carried`: toma el último publicado en o antes del día (D141). **Carga inicial** y huecos más antiguos: `eurofxref-hist.xml` (histórico completo, mismo formato) desde la fecha del consumo más antiguo. El job `pricing.snapshot` corre a las 17:30 de Madrid (el BCE publica hacia las 16:00) y al arrancar el worker.
- **Carga inicial de precios**: el primer snapshot de models.dev se guarda con `valid_from` = fecha del consumo más antiguo en `usage_events` (F1 envía datos antes de que exista `pricing`; incluye el backfill D25). Si un precio cambió en ese intervalo, se corrige con una migración que inserta la versión con su `valid_from` (como los canales, D96; sin endpoint) y el barrido revalora los periodos abiertos.

## ACL de Keycloak

JWT validado por JWKS (emisor, `aud=forge-api` y `azp` de `forge-cli` o `forge-web`, D188). Claims → `Person` (`sub`, `email`, `name`); roles de cliente `forge-user`, `forge-manager`. Alta automática de `Person` en el primer acceso. Los roles de Keycloak son los únicos permisos (D63, D83). Keycloak es accesible desde internet (dispositivos fuera de la red de Hiberus) ✅.
