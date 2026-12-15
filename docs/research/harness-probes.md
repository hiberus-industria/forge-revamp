# Sondas de comportamiento de los harnesses

> Registro vivo (D113). Una duda sobre cómo se comporta Claude Code, Copilot CLI u opencode se resuelve aquí con una sonda, no con una pregunta abierta. Las sondas lanzan sesiones reales con el modelo más barato y esfuerzo bajo, en un repo temporal, y leen **solo metadatos** (tipos, claves, contadores de tokens, ids), nunca texto (D4).

## Cómo se usa

```
python3 tools/harness-probe/probe.py --list          # escenarios
python3 tools/harness-probe/probe.py all             # todos (~1 min y céntimos)
python3 tools/harness-probe/probe.py copilot turns   # uno
```

- **Duda nueva**: añadir un escenario en `probe.py` con sus comprobaciones (✅/❌), ejecutarlo y copiar el resultado a la tabla de abajo, con versión y fecha. Si contradice un documento, se corrige ese documento.
- **Nueva versión de un harness** o subida del rango probado de un recolector (D104): volver a pasar `all` y actualizar la tabla.
- **Modelos** (`CHEAP` en `probe.py`): Claude Code `haiku`, Copilot CLI `claude-haiku-4.5`, opencode `litellm/glm-5.3-flash`.
- **VS Code** no se puede automatizar (necesita la interfaz): sus comprobaciones se hacen a mano y se anotan en esta misma tabla.
- Las sondas crean sesiones reales en las BD y carpetas locales de cada harness (con el título o la carpeta `forge-probe-*`).

## Resultados

| Harness y versión | Escenario | Comprobación | Resultado | Fecha |
|---|---|---|---|---|
| Claude Code 2.1.340 | turns | Reanudar (`--resume`) mantiene el `sessionId` | ✅ | 2026-12-09 |
| Claude Code 2.1.340 | turns | En `-p` las líneas `user` no traen `origin` → `initiator` nulo (D107) | ✅ | 2026-12-09 |
| Claude Code 2.1.340 | turns | `usage.output_tokens_details.thinking_tokens` presente y ≤ `output_tokens`: `output` incluye el razonamiento (D111) | ✅ | 2026-12-09 |
| Claude Code 2.1.340 | compaction | La compactación **automática** va a `subagents/model-calls/calls.jsonl.record` con `source = compact` y `usage`; el transcript marca `compact_boundary` con `trigger = auto` | ✅ | 2026-12-09 |
| Claude Code 2.1.341 | turns | Las cinco comprobaciones de 2.1.340 (sesión al reanudar, 3 mensajes en `-p`, sin `origin` en `-p`, `thinking_tokens` presente y ≤ `output_tokens`) | ✅ | 2026-12-10 |
| Claude Code 2.1.341 | compaction | La compactación **automática** (`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=1`) va a `model-calls` con `source = compact`, `usage` y `requestId`; `compact_boundary` con `trigger = auto`. La sonda fuerza `autoCompactEnabled` con `--settings`: si está desactivado en `~/.claude/settings.json`, la variable no tiene efecto | ✅ | 2026-12-10 |
| Claude Code 2.1.341 | turns | En `-p` las líneas llevan `entrypoint = sdk-cli` (no `sdk-ts`: no cambia el proveedor, D60) | ✅ | 2026-12-10 |
| Claude Code 2.1.347 | statusline | El JSON de entrada de la statusline trae `session_id`, `cwd`, `workspace.current_dir`, `model.id` **sin** sufijo de variante (`claude-haiku-5-5`, igual que `message.model`) y `context_window.context_window_size` (1.000.000 con haiku) y `used_percentage` (nulo antes de la primera llamada). Sin tokens: la statusline se pinta al arrancar (tmux; acepta el aviso de confianza de la carpeta). Base de D173 | ✅ | 2026-12-15 |
| Copilot CLI 1.0.124 | turns | 3 turnos → 3 filas `initiator = user`, también en `-p` y al reanudar | ✅ | 2026-12-09 |
| Copilot CLI 1.0.124 | turns | `reasoning_tokens ≤ output_tokens`: `output` incluye el razonamiento (D111) | ✅ | 2026-12-09 |
| Copilot CLI 1.0.124 | turns | La BD no guarda la versión del CLI | ✅ | 2026-12-09 |
| opencode 2.5.0 | turns | 3 turnos → 3 filas `user` y cada una abre una llamada | ✅ | 2026-12-09 |
| opencode 2.5.0 | turns | `session_v2.version` = versión del CLI al crear la sesión | ✅ | 2026-12-09 |
| opencode 2.5.0 | turns | Las filas `user` solo traen `text`, `time`, `files` y `agents`: sin marca de origen | ✅ | 2026-12-09 |
| opencode 2.4.3 | turns | 3 turnos → 3 filas `user` y cada una abre una llamada; `session_v2.version` = versión del CLI; las filas `user` de la persona solo traen `text`, `time` y `files` (también pueden traer `agents` y `skills`): sin marca de origen | ✅ | 2026-12-10 |
| opencode 2.4.3 | compaction | Compactación pedida por API (`POST /api/session/{id}/compact`): deja una fila `type = 'compaction'` con `status = completed`, `model`, `tokens`, `cost` y `time.created`, **sin `time.completed`**, y con `summary` (texto, no se lee). `occurredAt` = `time.created` | ✅ | 2026-12-10 |
| opencode 2.4.3 | plugin | Un plugin global es una **carpeta** `~/.config/opencode/plugins/<nombre>/` (sin `package.json`, sin entrada en `opencode.json`) con `tui.js` (y `server.js` para el lado servidor), cada uno con `export default {id, setup(ctx)}`. El `ctx` de la TUI trae `ui.toast.show({title?, message, variant: info\|success\|warning\|error, duration?, sessionID?})`, `data.on(tipo, fn)` (devuelve la baja), `client` y `storage`; `setup` puede devolver una limpieza. Desde el plugin se puede lanzar un comando con `node:child_process` (y `Bun.spawnSync`). El toast se pinta (TUI en un pty con `XDG_*` aislados). Sin verificar: qué evento llega por `data.on` tras cada turno (`session.idle` existe en el esquema) y si acepta `tui.ts` | ✅ | 2026-12-15 |
| Copilot CLI 1.0.117 | turns | Las tres comprobaciones de 1.0.124 (3 filas `user` también en `-p` y al reanudar, `reasoning ≤ output`, sin versión en la BD); BD en schema 11 | ✅ | 2026-12-10 |
| VS Code 1.150 + Copilot Chat 0.78.0 (a mano) | Remote-WSL | `~/.vscode-server/server-env-setup` se ejecuta al arrancar el servidor y `COPILOT_OTEL_*` ganan a los settings de Windows: el fichero se escribe en la distro | ✅ | 2026-12-10 |
| VS Code 1.150 + Copilot Chat 0.78.0 (a mano) | Remote-WSL | La sesión está en el `workspaceStorage` de Windows; `workspace.json` = `vscode-remote://wsl%2B<distro>/…` | ✅ | 2026-12-10 |
| VS Code 1.150 + Copilot Chat 0.78.0 (a mano) | chat | `input_tokens` incluye `cache_read` (41.505 frente a 40.448); `max_prompt_tokens` en todos los `chat`; un turno = una traza con el `invoke_agent` raíz escrito al final | ✅ | 2026-12-10 |
| VS Code 1.150 + Copilot Chat 0.78.0 (a mano) | NES | Los spans `chat` de `XtabProvider` no traen `copilot_usage_nano_aiu` | ✅ | 2026-12-10 |
| VS Code 1.150 + Copilot Chat 0.78.0 (a mano) | Windows | Truncar el fichero OTEL con VS Code abierto funciona y VS Code sigue escribiendo desde el byte 0, sin bytes nulos | ✅ | 2026-12-10 |
| VS Code 1.150 (a mano) | agente Claude | Con un modelo del grupo Copilot (el único grupo visible) el transcript sale con `entrypoint = sdk-ts` y sin `requestId` (D60). El modo `native` sigue sin probar | ✅ | 2026-12-10 |
| VS Code 1.150 + Copilot Chat 0.78.0 (código y macOS) | doctor | VS Code guarda en `User/globalStorage/state.vscdb` (y en `User/profiles/<id>/globalStorage/state.vscdb` por perfil), tabla `ItemTable`, la clave `chat.setupContext` (JSON) con `installed`, `disabled`, `disabledInWorkspace` y `hidden` de la extensión de chat (`chatEntitlementService.ts`, `chatSetupContributions.ts`); se lee en solo lectura con VS Code abierto. `chat.disableAIFeatures` no se guarda ahí: solo en settings | ✅ | 2026-12-11 |
| VS Code 1.150 + Copilot Chat 0.78.0 (a mano) | doctor | Desactivar la extensión de chat deja `chat.setupContext.disabled = true` y no se escribe el fichero OTEL; `forge doctor` da «VS Code: fichero de telemetría» ✓ con el motivo | ✅ | 2026-12-11 |

## Comprobaciones sobre datos locales reales (sin sesión nueva)

Leídas el 2026-12-09 en la máquina de desarrollo, solo con claves y contadores.

| Harness | Comprobación | Resultado |
|---|---|---|
| Claude Code | Las líneas de `subagents/agent-*.jsonl` llevan el `sessionId` de la sesión padre (D109) | 4.931 de 4.931 |
| Claude Code | `thinking_tokens` presente en las llamadas `assistant` | 14.589 de 14.591, nunca mayor que `output_tokens` |
| Claude Code | El transcript no distingue la variante de contexto ampliado en `message.model` (F018) | Ningún `[1m]` ni marca en 14.580 llamadas |
| Claude Code | `model-calls`: versiones y `source` vistos | Desde 2.1.339; solo `compact` |
| Claude Code | Valores de `origin.kind` en líneas `user` (2026-12-10, 2.1.33x–2.1.341) | `human`, `peer`, `task-notification` y `coordinator` (1, en un subagente); sin `origin` en `tool_result` y meta |
| Claude Code | Recolector P1.4b sobre todos los transcripts locales (2026-12-10) | 1.733 llamadas, 0 malformadas; 103 `user` frente a 104 mensajes `human` (el último, sin respuesta aún) |
| Copilot CLI | Mensajes de la persona (`user.message` sin `source`) frente a filas `initiator = user` | 37 de 39; los 2 restantes son *steering* (mensaje escrito durante un turno) |
| Copilot CLI | `reasoning_tokens ≤ output_tokens` | 1.074 de 1.074 filas con razonamiento |
| opencode | Avisos inyectados (trabajos en segundo plano, fin de un subagente) | Filas `type = 'synthetic'`, no `user`; 25 llamadas siguen a una fila `synthetic` (son `agent`) |
| opencode | `output` sin razonamiento (D111) | `tokens.output` y `tokens.reasoning` por separado (sonda: 3 frente a 50) |
| opencode | Filas `user` con `$.metadata` (2026-12-10) | Solo `metadata.automation` (las escribe una automatización de opencode, no la persona): 1 fila en 2.4.3 |
| opencode | `time_updated` frente a `$.time.completed` en llamadas completadas | `time_updated ≥ completed` en 5.455 de 5.455 (como mucho 35 ms después) |
| opencode | Llamadas completadas sin `$.tokens` | 10, todas sin `$.cost` (`finish = error` o abortadas): no son consumo |
| opencode | Qué precede a una llamada de una sesión raíz (entre `user`, `synthetic`, `assistant`, `compaction`) | 337 filas `user` abren 337 llamadas; las filas `system` e `idle` nunca van entre `user` y su llamada |
| opencode | Recolector P1.4c sobre la BD local (2026-12-10, sesiones 1.1.49–2.4.3) | 5.447 llamadas, 0 malformadas, 0 fallos de comprobaciones de sentido; 338 `user`, 997 `subagent`, 2 `compaction`; la segunda pasada no relee nada |
