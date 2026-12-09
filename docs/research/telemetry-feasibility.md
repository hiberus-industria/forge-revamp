# Viabilidad de datos: telemetría por harness y señales de resultado

> Investigación del 2026-12-08. Comprueba si se pueden obtener los datos necesarios para ampliar Forge de «cuánto y a quién se imputa» a «qué se consiguió y cómo se trabajó» (unidad de trabajo, salud de sesión, señales de resultado). **Es evidencia, no decisión**: lo decidido a partir de aquí está en `grilling/decisions.md` (D88–D94); en particular, D94 descarta buena parte de lo que aquí aparece como viable. Las correcciones a lo ya diseñado están aplicadas en `architecture/04-acl.md`.

## Método

- **Documentación oficial** de cada harness y de GitHub y Redmine.
- **Código público**, leído sin ejecutar:
  - opencode `anomalyco/opencode@v2.4.6`;
  - Copilot en VS Code `microsoft/vscode@7494cf5` (`extensions/copilot` v0.79.0);
  - esquema de eventos del bundle de Copilot CLI 1.0.121;
  - tipos de `@anthropic-ai/claude-agent-sdk@0.3.337`;
  - Redmine `app/views/**/*.api.rsb`;
  - lectores de terceros: ccusage, claude-code-log, llm-tokei, tokscale, toktrail.
- **Datos locales de un desarrollador** (macOS), con versiones Claude Code 2.1.304–2.1.339, Copilot CLI 0.0.396–1.0.121, Copilot Chat 0.77–0.79 y opencode ≤ 2.3.0. **Solo estructura**: nombres de campos, valores de campos enumerados, recuentos y rangos de fechas. No se leyó ni guardó texto de prompts, respuestas, argumentos ni código, y no se generaron sesiones nuevas.
- **GitHub**: llamadas `gh api` de solo lectura sobre un repo público (`cli/cli`) e introspección del esquema GraphQL.

**Límite de la muestra**: una sola persona, en un modo de trabajo concreto. Lo que no aparece en esos datos (plan mode, compactación manual, *fast mode*, reintentos, Copilot vía opencode) queda ⚠️ hasta tener fixtures.

Leyenda: ✅ viable y comprobado · ⚠️ parcial, no documentado o por verificar con datos reales · ❌ no viable.

## Matriz

| Dato | Claude Code | Copilot CLI | Copilot VS Code | opencode v2 |
|---|---|---|---|---|
| Tamaño de contexto por llamada | ✅ | ✅ | ✅ (con desglose en `chatSessions`) | ✅ |
| Subagentes y su árbol | ✅ | ✅ | ✅ | ✅ |
| Compactación | ✅ | ✅ | ✅ (salvo modo `inline`) | ✅ código · ⚠️ sin datos locales |
| Turnos de la persona | ✅ (no documentado) | ✅ sonda 1.0.124 (el *steering* no abre turno) | ✅ | ✅ sonda 2.5.0 (lo inyectado va en filas `synthetic`) |
| Herramientas: nombre, MCP, éxito/error | ✅ | ✅ solo `events.jsonl` | ✅ | ✅ |
| Herramienta aprobada o rechazada | ✅ (no documentado) | ✅ `events.jsonl` | ✅ solo `chatSessions` | ⚠️ solo `permission.rejected` como error |
| Latencia por llamada | ⚠️ por turno (por llamada, solo OTel) | ✅ | ✅ | ✅ |
| Interrupciones | ✅ | ✅ | ✅ | ✅ |
| Reintentos y rate limits | ⚠️ solo OTel | ❌ no se persisten | ⚠️ solo `chatSessions` | ❌ solo plugin u OTel |
| Modo, esfuerzo, cambios de modelo | ✅ (plan y fast sin observar) | ✅ | ✅ `chatSessions` · ⚠️ OTEL | ✅ |
| Líneas añadidas/borradas | ✅ por sesión | ✅ por llamada | ⚠️ solo bloques aceptados, sin sesión | ✅ por llamada (`write` sin diff) |
| Quedarse o deshacer ediciones | — | — | ✅ solo `chatSessions` | — |
| Vínculo sesión → PR o commit | ✅ `pr-link` | ⚠️ `session_refs` | ✅ Chronicle `session_refs` | ❌ |
| Configuración (skills, MCP, agentes, hooks, instrucciones) | ✅ | ✅ | ✅ | ⚠️ |
| Aviso en vivo en la sesión | ✅ statusline | ⚠️ statusline experimental | ❌ | ✅ toast (plugin v2) |
| Retención local | ⚠️ 30 días | ✅ sin poda | ✅ sin caducidad | ⚠️ sin poda; un *revert* borra mensajes |

| Señal de resultado | Viable | Fuente |
|---|---|---|
| Tamaño de la PR (±líneas, ficheros, commits) | ✅ | REST `GET /pulls/{n}` o GraphQL |
| Línea temporal de la PR (borrador, lista, primera revisión, merge o descarte) | ✅ | Webhook `pull_request` y `timelineItems` |
| Revisiones (estado, humano o bot, recuento de comentarios) | ✅ | `/pulls/{n}/reviews`; «ronda» hay que definirla |
| CI (fallos antes del merge, re-runs) | ✅ | Checks y Actions, por SHA de la head |
| Issue: etiquetas, tipo, sub-issues, reabierta, PR que la cerró, motivo de cierre | ✅ | Webhook `issues`, GraphQL |
| Commits co-firmados por IA | ✅ | GraphQL `Commit.authors` (sin leer el mensaje) |
| Horas estimadas e imputadas (Redmine) | ✅ | `estimated_hours`, `spent_hours` (permiso *Ver tiempo dedicado*) |
| Commits y diff locales antes del push | ✅ | `git log --numstat`, `git diff --numstat` |
| Reverts | ⚠️ | Heurística: rama `revert-<N>-…` + `cross-referenced` |
| Bug causado por una PR | ❌ | GitHub no tiene ese vínculo |

## Conclusiones

1. **Lo propuesto es viable**, salvo tres datos:
   - **Qué PR causó un bug** (❌): solo por convención (etiqueta `regression` + relación con la issue original). Con 7 personas tampoco daría una tasa fiable.
   - **Reintentos y rate limits** (❌/⚠️): solo en OTel, en vivo o en ficheros con contenido. Poco valor; se descartan.
   - **Commits y push del agente** (⚠️/❌): ningún harness los registra de forma fiable. Se cubren desde GitHub, git local y el vínculo sesión → PR.
2. **Los datos ricos están en ficheros que mezclan metadatos y contenido**:
   - Claude Code: líneas `api-request` y `toolUseResult`;
   - Copilot CLI: `events.jsonl`;
   - VS Code: `chatSessions` y Chronicle;
   - opencode: partes `tool` y `diagnostics`.

   Incluso el OTEL de VS Code con `captureContent=false` exporta mensajes de error y comandos de hook. La regla operativa de D4 tiene que ser: **leer con lista blanca por tipo de registro y campo, y que ningún texto salga del equipo**, con tests que lo demuestren. Ya se aplica en los transcripts de Claude Code; hay que formalizarla.
3. **Hay fuentes nuevas, más completas que las de `04-acl.md`**:
   - Copilot CLI: `session-state/<id>/events.jsonl`;
   - VS Code: `chatSessions/*.jsonl` y Chronicle `globalStorage/github.copilot-chat/session-store.db`;
   - opencode: partes `tool` (en `session_part` desde v2.4.0).
4. **OTel no hace falta en el MVP.** Solo añade la latencia por llamada de Claude Code y los reintentos. En Claude Code exige un receptor OTLP local (no hay exportador a fichero) y no permite recuperar historial. En Copilot CLI ya hay un OTel configurado por la organización (ver § Copilot CLI).
5. **Tres harnesses registran el vínculo sesión → PR de forma nativa**: `pr-link` en Claude Code, `session_refs` en Copilot CLI y Chronicle en VS Code. Es útil para la unidad de trabajo y como pista cuando la rama no resuelve.
6. **Lo que no se lea pronto se pierde**: Claude Code borra transcripts a los 30 días y en opencode un *revert* borra mensajes. Ampliar el contrato es decisión previa a P1.4.

---

## Claude Code

Fuente principal: transcripts JSONL (`~/.claude/projects/<cwd>/<session>.jsonl` y `<session>/subagents/agent-<id>.jsonl`). Muestra: 102 transcripts, 64.220 líneas, 0 sin parsear.

**El formato no está documentado y ha crecido.** Hay más de 30 tipos de línea:
- `user`, `assistant` y `system/*` (`compact_boundary`, `turn_duration`, `local_command`…);
- `attachment`, `api-request`, `api-request-blob`, `permission-mode`, `pr-link`, `cost-state`, `tools-used`, `queue-operation`, `last-prompt`, `ai-title`, `file-history-*`, `worktree-state`, `derived-from`, `fork-context-ref`, entre otros.

Los campos clave solo se han observado en 2.1.304–2.1.339, así que hacen falta fixtures por versión y todos los campos opcionales.

| Dato | Fuente exacta | Evidencia | Veredicto |
|---|---|---|---|
| Contexto | `assistant.message.usage.input_tokens + cache_read_input_tokens + cache_creation_input_tokens`. Extras: `output_tokens_details.thinking_tokens`, `server_tool_use.*`, `diagnostics.cache_miss_reason` | Doc statusline y OTel; 12.583/12.583 | ✅ |
| Subagentes | Fichero `agent-<id>.jsonl` (`sessionId` = padre). `agent-<id>.meta.json`: `agentType`, `toolUseId` (= `tool_use.id` del `Agent` padre), `parentAgentId`, `spawnDepth`, `model`. Línea `assistant.attributionAgent` | 48/48 vínculos | ✅ (`meta.json` no documentado, 7 variantes de claves) |
| Compactación | `system/compact_boundary.compactMetadata.{trigger, preTokens, postTokens, durationMs}`; la sigue un `user` con `isCompactSummary` (su texto es contenido). La llamada que resume no está en el transcript: va a `<sesión>/subagents/model-calls/calls.jsonl.record` (`attachment.type = model_call`, `source = compact`, `came.usage`) — prueba del 2026-12-09, abajo | 14/14 (`auto`); SDK `SDKCompactBoundaryMessage`; claude-code-log | ✅ |
| Turnos humanos | `user.origin.kind == "human"` (también `promptSource`, `turnOrigin`). Respaldo: no `isMeta`, sin `tool_result`, sin prefijo `<command-name>`/`<local-command-`/`<bash-`/`<task-notification>`/`<system-reminder>`/`[Request interrupted`. Excluir subagentes. Comandos slash aparte | Ambos métodos coinciden en 273/273 | ✅ (`origin` no documentado) |
| Herramientas | `tool_use.name` (MCP `mcp__<srv>__<tool>`; `attributionMcpServer`, `attributionSkill`); `tool_result.is_error` (ausente = éxito; solo Bash escribe `false`) | 6.727 llamadas, 140 errores | ✅ |
| Permisos | `user.permissionDecision.{decision, source, reasonType}`, `toolDenialKind` | 6.694 líneas | ✅ (no documentado) |
| Latencia | Solo `system/turn_duration.durationMs` (por turno) y `cost-state.totalAPIDuration` (por sesión); `stop_reason` por llamada | 303 turnos | ⚠️ por llamada solo OTel (`api_request.duration_ms`, `ttft_ms`) |
| Interrupciones y errores | Prefijo `[Request interrupted by user`, `interruptedMessageId`; `isApiErrorMessage` + `model:"<synthetic>"` + `apiErrorStatus` | 5 y 1 casos | ✅ |
| Reintentos | No observados en el transcript (el SDK emite `system/api_retry`, sin confirmar que se persista) | — | ⚠️ solo OTel |
| Modo y esfuerzo | `permission-mode`, `user.permissionMode`, `assistant.effort`, `usage.speed`, `message.model` frente a `requestedModel` | Todo `auto`/`medium`/`standard` | ✅ (plan y fast sin observar) |
| Líneas ± | `cost-state.totalLinesAdded/Removed` (acumulado por sesión, sin contenido). Por llamada solo contando `+`/`-` de `structuredPatch.lines`, que es contenido | 52/54 sesiones | ✅ por sesión |
| Ficheros tocados | `Edit`/`Write`/`NotebookEdit` + `toolUseResult.bashEditDiff.files[]` (ediciones vía Bash). Rutas: hashear en local | ≈1.000 `bashEditDiff` | ✅ |
| Sesión → PR | Línea `pr-link.{prNumber, prRepository}`; `toolUseResult.gitOperation.pr.{number, action}` | 462 líneas | ✅ |
| Commits del agente | `gitOperation.commit` solo capturó cherry-picks | 4/4 cherry-pick | ⚠️ no fiable |
| Configuración | Attachments `skill_listing.names`, `agent_listing_delta.addedTypes`, `mcp_instructions_delta.addedNames`, `instructions.files[].{type, path}`, `hook_success.{hookName, hookEvent, exitCode}`. En disco: `~/.claude/{skills, agents, settings.json}`, `.claude/*`, `.mcp.json`, `~/.claude.json` (`mcpServers`, `skillUsage`) | Doc claude-directory | ✅ |
| Retención | `cleanupPeriodDays` (por defecto 30). `CLAUDE_CODE_SKIP_PROMPT_HISTORY` desactiva los transcripts | Doc claude-directory | ⚠️ |

**Contenido que el lector nunca debe procesar**:
- `api-request` y `api-request-blob` (system prompt, herramientas, mensajes), `last-prompt`, `ai-title`, `queue-operation.content`;
- `attachment.*.content`/`stdout`, `assistant.wireToolInputs`;
- `user.toolUseResult` salvo los campos numéricos y enumerados citados;
- `meta.json.description`;
- `~/.claude/history.jsonl` (prompts; la retención no lo borra).

**OTel oficial** ([monitoring-usage](https://code.claude.com/docs/en/monitoring-usage)):
- Desactivado por defecto. Se activa con `CLAUDE_CODE_ENABLE_TELEMETRY=1` en `~/.claude/settings.json › env`, sin administrador.
- **No hay exportador a fichero**: Forge tendría que ser receptor OTLP.
- Añade lo que el transcript no tiene: `api_request.duration_ms`/`ttft_ms`, `api_error.attempt`, `api_retries_exhausted`, `commit.count`, `pull_request.count`, `tool_result.{success, duration_ms}`, `active_time.total`.
- Envía `user.email` por defecto. Los flags de contenido (`OTEL_LOG_USER_PROMPTS`, `OTEL_LOG_TOOL_DETAILS`, `OTEL_LOG_RAW_API_BODIES`…) deben quedar apagados.

**Statusline** ([statusline](https://code.claude.com/docs/en/statusline)):
- El JSON de entrada trae `session_id`, `transcript_path`, `context_window.{used_percentage, context_window_size, current_usage}`, `cost.*`, `effort`, `fast_mode`, `pr.*` y `workspace.repo`.
- Basta para avisos en vivo (contexto alto, coste de sesión) sin leer el transcript.

## Copilot CLI

Fuentes: `~/.copilot/session-store.db` (esquema **10**) y `~/.copilot/session-state/<id>/events.jsonl`. Esquema de eventos: `schemas/session-events.schema.json` del bundle (223 tipos, con marca `ephemeral` en los que nunca se escriben a disco).

**Cobertura local**:
- `assistant_usage_events` tiene filas de 33 sesiones, desde 2026-07-14.
- `events.jsonl` existe en 87 sesiones, desde 2026-01-28.
- El uso por llamada (`assistant.usage`) es efímero en `events.jsonl`. Solo desde 2026-12 hay un registro persistente por llamada (`session.usage_record`).

| Dato | Fuente exacta | Evidencia | Veredicto |
|---|---|---|---|
| Contexto | `assistant_usage_events.input_tokens` (incluye caché). Límite: `session.compaction_start.tokenLimit`, `session.usage_record.usage.maxPromptTokens` | Esquema `assistant.usage.inputTokens` | ✅ |
| Subagentes | BD: `initiator='sub-agent'`, `agent_id = parent_tool_call_id` = `toolCallId` del `task`. Eventos `subagent.started/completed.{toolCallId, agentName, durationMs, totalTokens, totalToolCalls}` | 13/13 | ✅ (sin marca antes de 2026-07-23) |
| Compactación | BD `initiator='compaction'`; eventos `session.compaction_start/complete.{trigger, tokenLimit, preCompactionTokens, success}` | 3 filas, 14 compactaciones | ✅ |
| Turnos humanos | `user.message` con `source` nulo, sin `isAutopilotContinuation`; `delivery` ∈ idle/steering/queued. BD: `initiator='user'` | 197/227 | ⚠️ aproximado |
| Herramientas | `tool.execution_start.{toolName, mcpServerName, mcpToolName}` + `tool.execution_complete.{success, error.code}` por `toolCallId`. **No están en la BD** | 5.659 llamadas, 184 fallos | ✅ |
| Permisos | `permission.requested.permissionRequest.kind`, `permission.completed.result.kind` (approved / denied-…) | 680 | ✅ |
| Latencia | BD `duration_ms`, `time_to_first_token_ms`, `inter_token_latency_ms`, `output_ttft_ms`; `finish_reason` ∈ tool_calls/stop | 100 % `duration_ms` | ✅ |
| Interrupciones | `abort.reason` (`user_initiated`; la versión antigua escribe `user initiated`) | 17 | ✅ |
| Reintentos y errores | `model.call_failure` y `assistant.turn_retry` son efímeros; las llamadas fallidas no entran en la BD | Esquema | ❌ desde disco |
| Modo | `session.mode_changed` (interactive/plan/autopilot), `session.permissions_changed.allowAllPermissions`, `session.model_change.{previousModel, newModel, source}`, BD `reasoning_effort` | 14 / 6 / 70 | ✅ |
| Líneas ± | `tool.execution_complete.toolTelemetry.metrics.{linesAdded, linesRemoved}` por llamada; `session.shutdown.codeChanges` (acumulado, se repite al reanudar) | 762 llamadas | ✅ |
| Ficheros tocados | BD `session_files(file_path, tool_name)`. Rutas: hashear en local | 194 distintos | ✅ |
| Sesión → PR o commit | BD `session_refs(ref_type ∈ commit/pr, ref_value)`; `session.start.context.{headCommit, baseCommit}` | 17 commits, 11 PRs | ⚠️ no documentado: no se sabe si el agente los creó o solo los mencionó |
| Configuración | `~/.copilot/mcp-config.json` (solo nombres; `env` puede llevar secretos), `~/.copilot/{agents, skills, hooks}`, `.github/{agents, skills, hooks}`, `AGENTS.md`, `.github/copilot-instructions.md`. Uso: `skill.invoked`, `hook.start/end`, `subagent.started.agentName` | Docs config-dir y command-reference | ✅ |
| Retención | Sin poda automática (`/session prune` manual). La BD se reconstruye con `/chronicle reindex`, sin confirmar que recupere `assistant_usage_events` | Bundle y docs | ✅ / ⚠️ |
| Aviso en vivo | `settings.json › statusLine` (posible flag `STATUS_LINE`; campos de stdin solo documentados por la comunidad) | Doc config-dir | ⚠️ |

**Contenido que no se debe leer**:
- columnas `sessions.summary`, `turns.user_message`/`assistant_response`;
- tablas `checkpoints` y `search_index` (índice FTS sobre el texto);
- en `events.jsonl`: `arguments`, `result`, `shellToolInfo`, `restrictedProperties`, `content`, `transformedContent`, `diff`, `newFileContents`, `fullCommandText`.

**`~/.copilot/data.db` es de la app de escritorio de Copilot y guarda `github_access_token`: Forge nunca debe abrirlo.**

**Hallazgos para la política**:
- Los logs (`~/.copilot/logs/`) muestran `OpenTelemetry configured from managed settings: exporter=otlp-http` (con captura desactivada) y errores de exportación. Es decir, hay configuración gestionada por la organización en Copilot CLI. La doc no aclara si una variable de usuario puede añadir un exportador a fichero.
- Copilot CLI sincroniza sesiones con la cuenta de GitHub por defecto (`remoteExport`). Hay que explicarlo en Ajustes › Privacidad.
- Issue [#4351](https://github.com/github/copilot-cli/issues/4351): `session.shutdown` subestima el coste tras compactar; `assistant_usage_events` es correcto.

## Copilot en VS Code

Fuentes, de `microsoft/vscode@7494cf5`, `extensions/copilot` v0.79.0:

| Fuente | Ruta | Activación | Contenido | Uso para Forge |
|---|---|---|---|---|
| OTEL del extension host | `outfile` configurado por Forge | Opt-in | Metadatos, con excepciones (abajo) | Consumo (ya en uso) y casi todo «cómo se hizo» |
| `chatSessions/<chat_session_id>.jsonl` | `workspaceStorage/<h>/chatSessions/` | Siempre | Conversación completa + metadatos | Modo, permisos, confirmaciones, quedarse/deshacer, errores, desglose del contexto. Solo con lista blanca estricta |
| Chronicle `session-store.db` | `globalStorage/github.copilot-chat/` | `github.copilot.chat.localIndex.enabled`, por defecto activo | Mismo esquema que el de Copilot CLI (`turns`, `checkpoints` con texto) | `sessions` (repo, rama, cwd), `session_files`, `session_refs`. 46/48 `sessions.id` = `chat_session_id` |
| `chatEditingSessions/*/state.json` | `workspaceStorage` | Siempre | **Código completo** | No usar |
| Agent Debug Log, SQLite de spans | — | Experimento u opt-in | Contenido | No usar |

| Dato | Fuente exacta | Evidencia | Veredicto |
|---|---|---|---|
| Contexto | `chat`: `gen_ai.usage.input_tokens` (= `prompt_tokens`, incluye caché), `cache_read`, `copilot_chat.request.max_prompt_tokens`. `chatSessions`: `promptTokenDetails[{category, label, percentageOfPrompt}]` (instrucciones, herramientas, mensajes, resultados, ficheros) | `chatMLFetcher.ts` L1056-1075; 560 locales | ✅ |
| Subagentes | `execute_tool runSubagent` → `invoke_agent <nombre>` hijo en la misma traza con `copilot_chat.parent_chat_session_id`; sus `chat` llevan `gen_ai.agent.name = tool/runSubagent-<nombre>` | `toolsService.ts` L166-188 | ✅ |
| Compactación | `chat` con `gen_ai.agent.name` = `summarizeConversationHistory[-full\|-simple]`; `chatSessions.result.metadata.summaries[].{summarizationMode, contextLengthBefore}` | `agentIntent.ts` L1181; 74 locales | ✅ (el modo `inline` no tiene span) |
| Turnos humanos | Un `invoke_agent` raíz por petición; `chatSessions.requests[]` sin `isSystemInitiated` | `toolCallingLoop.ts` | ✅ (`copilot_chat.turn_count` cuenta rondas, no turnos) |
| Herramientas | `execute_tool <nombre>`: `gen_ai.tool.name` (MCP `mcp_<srv>_<tool>`), duración, status, `error.type`, `skill_name` | `extractToolParameters.ts` | ✅ |
| Confirmación | OTEL: un rechazo es `CancellationError`, indistinguible de un error. `chatSessions`: `isConfirmed.type` (0 denegada … 4 usuario, 5 omitida) | `languageModelToolsService.ts` L733-810 | ✅ solo `chatSessions` |
| Latencia | Inicio/fin del span, `copilot_chat.time_to_first_token` | — | ✅ |
| Errores y rate limits | `gen_ai.response.finish_reasons` es fijo (`stop`/`cancelled`/`error`). Los spans de respuestas HTTP fallidas (429, cuota) parecen no cerrarse y no se exportan. `chatSessions.result.errorDetails.code` (rateLimited, quota_exceeded…) | `chatMLFetcher.ts` L429, L584-648 | ⚠️ solo `chatSessions` |
| Reintentos | Span `chat` nuevo con `gen_ai.agent.name` que empieza por `retry-` | L359, L608 | ✅ |
| Modo y modelo | `chatSessions.requests[].modeInfo.{modeId, permissionLevel}` (default/autoApprove/autopilot), `modelId`, `selectedModel.metadata.multiplier`, `modelConfiguration.reasoningEffort`. OTEL: solo agentes custom (`copilot_chat.mode_name`) | 348/133/37 | ✅ `chatSessions` · ⚠️ OTEL |
| Ediciones | OTEL: logs `copilot_chat.edit.feedback` y `edit.hunk.action.{lines_added, lines_removed}`, con `request_id` y sin sesión. `chatSessions.requests[].editedFileEvents[].eventKind` (1 quedarse, 2 deshacer, 3 modificada por la persona) | `userActions.ts` L163-282; 587/1/687 | ⚠️ |
| Completions (ghost text) | Sin OTEL. Las *next edit suggestions* (`XtabProvider`) emiten spans `chat` sin sesión | grep `completions-core` | ❌ (se descartan) |
| Sesión → PR | Chronicle `session_refs` (de llamadas MCP de GitHub y de `gh`/`git commit` en el terminal) | 0 filas locales | ⚠️ |
| Configuración | `.github/{instructions, prompts, agents, skills, hooks}`, `AGENTS.md`, `CLAUDE.md`, `.vscode/mcp.json`, `~/.copilot/*`. Uso: span `execute_hook`, `skill_name` | Constantes `promptSyntax` | ✅ |
| Retención | OTEL sin rotación; `chatSessions` limitado a 400 sesiones por workspace, sin caducidad temporal | `chatSessionStore.ts` L38 | ✅ |

**Atributos que el OTEL exporta aunque `captureContent=false`** (lista blanca obligatoria):
- `status.message` de errores y eventos `exception` (mensaje y traza);
- `copilot_chat.hook_command`;
- `copilot_chat.request.options` (puede llevar `prediction` con código);
- `copilot_chat.file.relative_path`.

## opencode v2

Fuente: `opencode*.db`, tablas `session_v2`, `session_message`, `session_part` y `project`. Código: `anomalyco/opencode@v2.4.6`. Ningún lector de terceros lee las tablas v2: no hay referencia externa.

| Dato | Fuente exacta | Evidencia | Veredicto |
|---|---|---|---|
| Contexto | `$.tokens.input + cache.read + cache.write` (es `promptTokens` de `compaction.ts:1040`). Con respuestas multi-iteración de Anthropic o con Google, los tokens guardados son los del contexto y no los facturados; `cost` sí es el facturado | `usage.ts`; 6.852/6.853 | ✅ |
| Subagentes | `session_v2.parent_id`, `session_v2.agent`; herramienta `subagent` (v2) → `state.metadata.sessionID`; `task` (v1) → `metadata.sessionId` | `tool/plugin/subagent.ts`; 63/63 | ✅ |
| Compactación | `type='compaction'`: `$.status`, `$.reason` (auto/manual), `$.cost`, `$.tokens`; `$.summary` es texto | `session-message.ts` desde v2.0.29 | ✅ código · ⚠️ sin filas locales |
| Turnos humanos | `type='user'` en sesiones raíz (`parent_id IS NULL`); turnos cerrados = `type='idle'.$.outcome` (succeeded/failed/interrupted). Hay filas `user` de subagentes, de objetivos (`goal`), automatizaciones y mantenimiento de memoria | 295 raíz / 63 hijas | ⚠️ |
| Herramientas | Parte `tool`: `name`, `state.status` (completed/error), `state.error.type`, `time.{created, ran, completed}`. MCP `<server>_<tool>`: casar el prefijo con los servidores configurados | 11.858 / 99 errores | ✅ |
| Latencia | `$.time.{created, firstToken, streamed, completed}` | `firstToken` en 239 filas (según versión) | ✅ |
| Fin e interrupción | `$.finish` (stop, length, tool-calls, content-filter, error, unknown); interrupción = `$.error.type='aborted'` o `idle.outcome='interrupted'`. De `$.error` leer solo `type` y `status` | 14 abortadas | ✅ |
| Reintentos | `$.retry` se borra al terminar; la tabla `event` no persiste por defecto | `message-updater.ts` L44 | ❌ solo plugin u OTel |
| Modo | `$.agent` (build, plan, explore, general, custom), `$.model.variant` (esfuerzo); filas `agent-switched`/`model-switched` | build 5.851, plan 37… | ✅ |
| Líneas ± | Herramientas `edit`/`patch`: `state.metadata.files[].{additions, deletions, status}` (antes `filediff.*`). `write` no tiene diff. `session_v2.summary_*` solo se rellena al importar v1 | `edit.ts:385`, `patch.ts:294` | ✅ |
| Ficheros tocados | `$.snapshot.files[]` por paso (incluye cambios hechos con bash). Rutas: hashear | 2.413 filas | ✅ |
| Sesión → PR / git | El comando de bash es contenido | — | ❌ (correlacionar por reflog y hora) |
| Configuración | `opencode.json(c)` global, de proyecto y `.opencode/`: `agents`, `commands`, `plugins`, `mcp.servers`, `instructions`; filas `system` con `metadata.instructionSources` | `config/discovery.ts` | ⚠️ |
| Aviso en vivo | Plugin v2 (`@opencode/plugin`): `api.toast.show`; hooks `ctx.tool.hook("execute.after")`, `ctx.session.hook("retry")`, `ctx.event.subscribe()` | `P/tui/context.ts:274-287` | ✅ (los plugins v1 no cargan en v2) |
| Retención | Sin poda. Un *revert* borra los mensajes posteriores al punto de revert | `projector.ts:1156-1170` | ⚠️ |

**Contenido que no se debe leer**:
- `$.content` y `session_part.data` de texto o razonamiento;
- `state.input`, `state.content`;
- `metadata.patch`/`diff`/`diagnostics` (este último va indexado por ruta absoluta);
- `$.summary`, `$.native`, títulos de sesión hija, `$.error.message`.

---

## Señales de resultado: GitHub, Redmine y git

### GitHub (App de la organización)

| Dato | Fuente exacta | Permiso | Veredicto |
|---|---|---|---|
| Tamaño de la PR | `GET /pulls/{n}` → `additions, deletions, changed_files, commits, review_comments` (el listado `GET /pulls` no los trae) | Pull requests | ✅ |
| Línea temporal | `created_at, draft, merged, merged_at, closed_at`; webhook `pull_request` (`ready_for_review`, `converted_to_draft`, `closed`); `timelineItems` (`READY_FOR_REVIEW_EVENT`, `HEAD_REF_FORCE_PUSHED_EVENT`, `REOPENED_EVENT`) | Pull requests / Issues | ✅ |
| Revisiones | `GET /pulls/{n}/reviews` → `state, user.type, submitted_at, commit_id`. El revisor de Copilot es `copilot-pull-request-reviewer[bot]`, `type=Bot` | Pull requests | ✅ |
| CI | `GET /commits/{sha}/check-runs` y `/check-suites` (`conclusion`); `GET /actions/runs?head_sha=` (`run_attempt` > 1 = re-run). Correlacionar por SHA (`pull_requests[]` puede llegar vacío); excluir el check de Copilot; `action_required` y `skipped` no son fallos | **Checks**, **Actions** | ✅ |
| Issues | `labels`, `issueType` (webhook `typed`), `subIssues`, `issues.reopened`, `stateReason` (COMPLETED, NOT_PLANNED, DUPLICATE), `ClosedEvent.closer` ↔ `PullRequest.closingIssuesReferences` | Issues | ✅ |
| Reverts | Rama head `revert-<N>-<rama>` y título `Revert "…"` (observado, no documentado) + `cross-referenced` en la PR N. Los `git revert` manuales no se detectan | Pull requests / Issues | ⚠️ |
| Bug → PR causante | No existe; solo relaciones issue↔issue (sub-issue, blocked-by, relates-to, duplicate) | — | ❌ |
| Co-firma de IA | GraphQL `Commit.authors` (GitHub interpreta `Co-authored-by` y devuelve solo identidades) | Contents | ✅ (por REST el mensaje es contenido) |
| Campo «Redmine» | GraphQL `ProjectV2Item.fieldValueByName("Redmine")`. El webhook `projects_v2_item` está en *public preview* y la doc solo indica disponibilidad `organization` | Projects (org) | ✅ lectura · ⚠️ webhook |
| Historial | REST y GraphQL devuelven PRs, revisiones y checks anteriores a la instalación; 5.000–12.500 req/h por instalación | — | ✅ (D75 no importa historial) |

Ampliación de la App respecto a `04-acl.md`:
- **Permisos**: *Checks: read* y *Actions: read*. Opcionales: *Commit statuses: read* (solo si hay CI externo) e *Issue Types: read* de organización (solo para el catálogo de tipos).
- **Webhooks**: `pull_request_review`, `pull_request_review_thread`, `check_suite`, `workflow_run`, `sub_issues`, `issue_dependencies`.

**«Ronda de revisión» no existe en GitHub.** Definición propuesta: número de `commit_id` distintos entre las revisiones humanas. Como indicador secundario, número de `CHANGES_REQUESTED` humanos.

Aparte: los **issue fields** de organización (GA 2026-07) podrían sustituir al campo «Redmine» de Projects (D67) sin depender de su webhook. Falta comprobar qué permiso de App piden.

### Redmine (clave personal)

- `GET /issues/{id}.json` → `tracker`, `status.is_closed`, `done_ratio`, `estimated_hours`, `total_estimated_hours`, `spent_hours`, `total_spent_hours`, `closed_on`.
- `spent_*` solo aparece si la persona tiene *Ver tiempo dedicado*.
- Antes de Redmine 5.0, el listado no trae horas ni `is_closed` (redmine.org #34857, #15855) y hay que pedir el detalle de cada tarea.
- `GET /time_entries.json?issue_id=N`.
- `journals.notes` y `time_entries.comments` ajenos son contenido: se descartan.

### Git local

- `git log --numstat --format='%H %aI %cI'`, `git diff --numstat <base>` y `git reflog --date=iso`. Dan commits, tamaño del diff (también lo no commiteado), rebases y resets antes del push.
- El reflog incluye el asunto de cada commit (contenido) y caduca a los 90 días.
- La rama base se deduce con heurística.
- Conviene enviar recuentos, no rutas.

### Cómo lo miden productos similares

Copilot usage metrics API, DX, Swarmia, LinearB, Jellyfish, Faros y DORA coinciden en:
- cycle time de la PR por etapas;
- throughput;
- tamaño de la PR;
- tiempo y rondas de revisión;
- rework (LinearB: cambios sobre código de menos de 21 días);
- change failure rate.

Todos usan medianas por cohortes, no valores por PR. Con 7 personas, las señales robustas son cycle time por etapas, tamaño, rondas humanas, CI en rojo antes del merge, PR cerrada sin merge, revert en pocos días e issue reabierta. Change failure rate necesita muestras grandes y un vínculo causal que GitHub no da.

Fuentes: [Copilot metrics](https://docs.github.com/en/copilot/concepts/copilot-usage-metrics/copilot-metrics), [DX AI Measurement Framework](https://getdx.com/ai-measurement-framework/), [Swarmia AI detection](https://help.swarmia.com/features/ai-tools/ai-tool-detection-and-filters), [LinearB new code](https://linearb.helpdocs.io/article/zi5bl0hpdh-new-code-metric), [DORA](https://dora.dev/guides/dora-metrics/).

---

## Prueba del 2026-12-09 (D107)

Sesión de prueba en Claude Code 2.1.340 con Haiku en modo `-p` (mensaje, mensaje, `/compact`, mensaje, `/clear`; 0,009 $), leyendo solo la estructura:
- **Compactación manual**: `system/compact_boundary` con `compactMetadata.{trigger: manual, preTokens: 25.317, postTokens: 7.844, durationMs, preservedSegment, preservedMessages, cumulativeDroppedTokens}`. La llamada que resume **no es una línea `assistant`**: está en `<sesión>/subagents/model-calls/calls.jsonl.record`, dos líneas `attachment` (`model_call`, `source: compact`): `sent` (`model`, `turns` = la conversación, `max_tokens`, `thinking`…) y `came` (`requestId`, `isAborted`, `isAnswered`, `stop_reason`, `usage` completo). Costó el 10 % de la sesión (por la diferencia de `cost-state.totalCostUSD`). Un recolector que solo lee `assistant` y `agent-*.jsonl` la pierde.
- **La caída del contexto no la delata**: la llamada siguiente a la compactación envió 26.166 tokens, más que antes (25.317), porque el system prompt y las herramientas pesan ~25.000. La heurística «caída > 50 %» no sirve en sesiones pequeñas.
- **`/clear`** abre un `sessionId` nuevo; su línea `derived-from` lo enlaza con la anterior (`sessions[].via: clear`); tras compactar, `derived-from` añade `via: compact` con el mismo id.
- **Modo `-p`**: las líneas `user` no llevan `origin`. En los transcripts interactivos de la misma máquina sí (`origin.kind`: `human`, `peer`, `task-notification`).
- **Tipos de línea nuevos** en 2.1.340: `session-owner`, `derived-from`, `api-request-route`, `api-request-shape`, `data-flow-records`, `atis-latch`, `cost-state`, `mode`.
- **Compactación automática**: no se pudo forzar con `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` en `-p`; queda para P1.4.

**Copilot CLI** (misma fecha, BD y `events.jsonl` locales, solo claves y números): `session.usage_record.usage.maxPromptTokens` y `session.compaction_start.tokenLimit` son **fijos por modelo** (Claude Opus 5.5: 200.000 en 95 registros; gpt-6-luna: 272.000 en 160), por debajo de la ventana del modelo. `assistant_usage_events` no los guarda (`token_details_json` solo lleva `batchSize`, `costPerBatch`, `tokenCount`, `tokenType`, `model`).

## Verificaciones pendientes (con datos reales, sin generar sesiones a propósito)

- **Claude Code**:
  - si `system/api_retry` se persiste en el transcript;
  - si una compactación **automática** también deja su llamada en `model-calls`, desde qué versión existe ese fichero y qué otros `source` aparecen (P1.4);
  - forma de plan mode y de *fast mode*.
- **Copilot CLI**:
  - si `/chronicle reindex` reconstruye `assistant_usage_events`;
  - qué significa exactamente `session_refs`;
  - si una variable de usuario puede añadir un exportador OTel a fichero cuando la organización impone `otlp-http`.
- **VS Code**:
  - si el span `chat` trae `copilot_chat.request.max_prompt_tokens` (límite efectivo, D107);
  - si el span de compactación lleva `chat_session_id`;
  - si los spans de NES (`XtabProvider`) traen `nano_aiu` > 0;
  - si `github.copilot.git.repository` coincide con la carpeta del chat.
- **opencode**:
  - filas reales de `compaction`, `agent-switched`/`model-switched` y `session_part` (v2.4+);
  - forma de `instructionSources`.
- **GitHub**:
  - re-runs vistos solo desde Checks;
  - permiso de App de los issue fields;
  - retención de los workflow runs antiguos.
