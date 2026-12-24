# Sondas de comportamiento de los harnesses

> Registro vivo (D113). Una duda sobre cómo se comporta Claude Code, Copilot CLI u opencode se resuelve aquí con una sonda, no con una pregunta abierta. Las sondas lanzan sesiones reales con el modelo más barato y esfuerzo bajo, en un repo temporal, y leen **solo metadatos** (tipos, claves, contadores de tokens, ids), nunca texto (D4).

## Cómo se usa

```
python3 tools/harness-probe/probe.py --list          # escenarios
python3 tools/harness-probe/probe.py all             # todos (~1 min y céntimos)
python3 tools/harness-probe/probe.py copilot turns   # uno
```

- **Duda nueva**: añadir un escenario en `probe.py` con sus comprobaciones (✅/❌), ejecutarlo y copiar el resultado a la tabla de abajo, con versión y fecha. Si contradice un documento, se corrige ese documento.
- **Nueva versión de un harness** o revisión de su tabla de equivalencias (`architecture/12-telemetry.md`): volver a pasar `all` y actualizar la tabla.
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

## Interfaces oficiales frente a los ficheros internos (2026-12-22)

> Contraste de la telemetría que publica cada harness con lo que guarda en sus ficheros internos, que aquí solo sirven para comprobarla (**D211**, ADR-16). Las pruebas en cada sistema, en *Viabilidad por sistema*. macOS, una máquina; Claude Code 2.1.345, Copilot CLI 1.0.124, opencode 2.5.0, VS Code 1.151.0 con Copilot Chat 0.79.0. Escenarios `otel*` de `probe.py` (los dos de opencode, en serie: comparten servicio).

| Harness | Escenario | Comprobación | Resultado |
|---|---|---|---|
| Claude Code | otel | Cada llamada del transcript (herramienta, subagente, reanudar, compactar) llega como evento `api_request` con el mismo `requestId` y los mismos tokens | ✅ 6 de 6 |
| Claude Code | otel | Se activa desde `settings` (`env` + `hooks`), sin variables del shell | ✅ |
| Claude Code | otel | `query_source = compact` y `agent_id` distinguen compactación y subagente | ✅ |
| Claude Code | otel | El hook `SessionStart` da `session_id` y `cwd`, y casa con `session.id` | ✅ |
| Claude Code | otel | Los eventos no llevan el texto del mensaje ni la carpeta. **Sí llevan `user.email`** (no se puede apagar) | ✅ / ⚠️ |
| Claude Code | otel | `api_request` trae `anthropic.plan`, `anthropic.provider` y `context_window_size`, que el transcript no tiene. No trae `message.id` ni el desglose de razonamiento | ✅ / ⚠️ |
| Claude Code | otel-interactive | Sesión interactiva (pty): mismos tokens; `initiator` derivado (primera llamada principal de cada `prompt.id` = `user`) igual al del transcript | ✅ 5 de 5 |
| Claude Code | otel-interactive | OTel trae además llamadas `prompt_suggestion`, que **no están en el transcript** | 2 en 2 turnos |
| Claude Code | otel-interactive | El hook `CwdChanged` avisa al cambiar de carpeta | ✅ |
| Claude Code | otel-gap | Receptor caído ~3 s, con el intervalo por defecto (5 s) | ✅ llega (con intervalo de 1 s se perdió) |
| Claude Code | otel-gap, otel-outage | Receptor caído 15 s o más | ❌ se pierde: no se reintenta después, ni subiendo `OTEL_EXPORTER_OTLP_TIMEOUT` a 60–120 s |
| Claude Code | otel-socket | Receptor muerto (`kill -9`) antes de cada turno y al cerrar la sesión, con **el puerto en manos de launchd** (activación por socket: arranca el proceso con la primera conexión) | ✅ 5 de 5 turnos, 4 muertes |
| Claude Code | otel-context | `OTEL_METRICS_INCLUDE_REPOSITORY=true` añade el repo (`vcs.repository.url.full`) a cada evento | ✅ |
| Claude Code | otel-context | Hook de tipo `http` al mismo receptor: `UserPromptSubmit` da `session_id` y `cwd`. `SessionStart` no llegó por HTTP (como comando, sí) | ✅ |
| Claude Code | otel-gap | `event.sequence` (correlativo del proceso) delata el hueco | ✅ |
| Copilot CLI | otel | Exportador a fichero: cada fila de la BD tiene su span `chat` con los mismos tokens y nano AIU | ✅ 6 de 6 |
| Copilot CLI | otel, otel-http | La compactación va marcada con `github.copilot.request.type = compaction` (su `initiator` es `agent`) | ✅ |
| Copilot CLI | otel-http | Por OTLP a un `http://` local, sin certificados: mismas llamadas que la BD (tokens, nano AIU). La web de GitHub dice que no exporta; `copilot help monitoring` y el changelog lo limitan a cuando hay variables de certificado | ✅ 4 de 4 |
| Copilot CLI | otel-http | Receptor muerto antes de un `copilot -p` entero: con el puerto en manos de launchd, llega; sin él, se pierde | ✅ / ❌ |
| Copilot CLI | otel | Repo y rama en `invoke_agent` (`github.copilot.git.repository` = `owner/name`, sin host; `.branch`); la carpeta, con el hook de usuario `sessionStart` | ✅ |
| Copilot CLI | otel | Dos sesiones a la vez en el mismo fichero | ✅ 168 líneas, 0 rotas |
| Copilot CLI | otel-http | Activarlo desde el `settings.json` del usuario (`telemetry.enabled`/`endpoint`) | ❌ sin efecto |
| Copilot CLI | — | Se activa con variables de entorno o con la clave `telemetry` de la configuración gestionada: del servidor (organización de GitHub) o de fichero, propiedad de root (documentado, **sin probar**). En macOS, `launchctl setenv` da la variable a los procesos nuevos de la sesión | ⚠️ / ✅ |
| opencode | otel | OTel nativo: span `SessionStep.attempt` con los mismos tokens y coste (su entrada incluye la caché) | ✅ 4 de 4 |
| opencode | otel | La compactación en el OTel nativo | ❌ no llega |
| opencode | otel | **Plugin de servidor** (`server.js`, `ctx.event.subscribe()`): `session.step.ended` y `session.compaction.ended` con tokens (razonamiento aparte), coste, sesión y carpeta (`location`); el primero trae además el id del mensaje, el mismo del `eventId` actual | ✅ 5 de 5 |
| opencode | otel | El OTel nativo depende del entorno: el del servicio (`opencode service set env`) y, si no hay servicio, el del shell. El plugin no necesita ninguno. `session.compaction.ended` lleva `text` (contenido): hay que filtrarlo | ⚠️ |
| opencode | otel-gap | Receptor caído ~3 s | ❌ pierde ese turno y el que se lanza justo al volver; a los ~62 s vuelve a llegar |
| opencode | otel-plugin | Plugin de servidor que **emite OTLP** con cola en disco: herramienta, subagente, compactación, caída de 15 s y servicio reiniciado con el receptor caído | ✅ 8 de 8, sin repetidos, con carpeta |
| opencode | otel-plugin | `session.usage.recorded` (llamadas de título y compactación, sin texto) no llega al plugin en 2.5.0: se usa `session.compaction.ended` | ⚠️ |
| opencode | otel-total | **Sin plugin**: OTel nativo con el puerto en manos de launchd y el receptor muerto (`kill -9`) antes de los turnos | ✅ 6 de 6 llamadas |
| opencode | otel-total | Compactación sin plugin: el total de la sesión (`session.get`: `cost`, `tokens`) menos lo recibido por OTel es igual a la fila `compaction` de la BD, en tokens y coste; en el subagente da cero | ✅ |
| opencode | otel-total | El span `SessionCompaction.compact` (sin uso) sale al compactar, y también sin compactar (§ Comportamientos que el diseño da por hechos); `session.get` trae la carpeta y responde con el servicio parado (`opencode api --standalone`) | ✅ |
| opencode | — | `GET /api/event?types=session.usage.updated` da en vivo el total de la sesión tras cada llamada, compactación incluida, sin texto | ✅ |
| Claude Code | otel-fields | Cada llamada trae esfuerzo, velocidad, duración, caché de 5 min y 1 h y el límite de contexto (`context_window_size`); no trae `message.id` ni el razonamiento por separado | ✅ |
| Claude Code | otel-fields | La carpeta de un subagente que trabaja en su propio worktree sale uniendo el `agent_id` de OTel con el hook `SubagentStart` | ✅ |
| Copilot CLI | otel-fields | `initiator`, esfuerzo y razonamiento iguales a la BD | ✅ |
| Copilot CLI | otel-fields | El `event_id` de la BD no viene en OTel, ni el límite de contexto | ❌ |
| opencode | otel-fields | Turnos: `Session.prompt` marca que la persona escribió, pero no en qué sesión, y el aviso de fin de un subagente a veces abre traza propia, así que contar trazas no vale. El evento `session.inbox.enqueued` sí lo distingue, pero lleva el texto (D4) | ❌ |
| opencode | otel-fields | El esfuerzo no viene en OTel; `session.get` da el de la sesión en ese momento | ⚠️ |
| VS Code (`code chat`) | — | Con el harness **Codex** del Agent Host (el que eligió VS Code): el uso va por la API de Copilot y **no deja spans** en el fichero OTEL ni filas en `session-store.db`. Queda en `~/.codex/sessions/**/rollout-*.jsonl` (`originator = vscode_agent_host`, `model_provider = vscode-proxy`), que Forge no lee | ❌ 2 de 2 |
| VS Code (`code chat`) | — | Con el harness **Copilot** del Agent Host: fila en `~/.copilot/session-store.db` con tokens, nano AIU, `initiator`, repo y rama, igual que Copilot CLI. Sin spans en el fichero de `COPILOT_OTEL_FILE_EXPORTER_PATH` (solo métricas de Copilot Chat) | ✅ 2 de 2 en la BD |
| Copilot CLI 1.0.124 | — | `COPILOT_OTEL_FILE_EXPORTER_PATH` (documentada y solo de Copilot) escribe el uso en un fichero aunque exista un `OTEL_EXPORTER_OTLP_ENDPOINT` de otra herramienta: no hace falta ocupar la variable global. `COPILOT_OTEL_ENDPOINT` (la usa VS Code por dentro) no tiene efecto en la CLI | ✅ / ❌ |
| Claude Code 2.1.345 y opencode 2.5.0 en **Linux** (Debian 13, systemd 257, arm64) | — | Puerto del propio receptor, cerrado 15 s: Claude Code pierde la llamada hecha durante la caída (1 de 3); opencode pierde esa y la siguiente (2 de 3), igual que en macOS | ❌ |
| Claude Code y opencode en **Linux** | — | Puerto en manos de systemd (`.socket` de usuario) y `kill -9` del receptor antes de cada turno | ✅ 4 de 4 en cada uno, sin repetidos |
| Claude Code y opencode en **Linux** | — | Puerto en manos de systemd y receptor muerto que tarda 45 s en volver; en Claude Code, también con la sesión cerrada mientras está caído | ✅ 2 de 2 en los tres casos |
| Codex CLI 0.169.0 | — | OTel oficial por OTLP (`[otel]` de `config.toml`, sin prompts): `codex.sse_event` con `event.kind = response.completed` trae los mismos tokens que `token_count` del rollout, además de modelo, esfuerzo y conversación. Lleva el email y el id de cuenta, que hay que descartar, y llamadas auxiliares con 2 tokens de entrada | ✅ 1 de 1 |
| VS Code 1.151.1 (`code chat`) | — | Con OTel activado por entorno (`COPILOT_OTEL_ENABLED`, `OTEL_EXPORTER_OTLP_ENDPOINT`), el Agent Host envía por OTLP las señales de Codex y las del motor de Copilot (una llamada auxiliar con tokens y nano AIU), sin texto. Los ajustes `chat.agentHost.otel.*` y una sesión completa con Copilot siguen sin probar | ⚠️ 1 intento |
| VS Code (`code chat`) | — | Con **Local** elegido en el selector, `code chat` abrió la sesión con Copilot: el harness Local queda **sin probar**, y también `chat.agentHost.otel.*` | ⚠️ 1 intento |

**Lectura.** OTLP sirve como idioma común de los tres, con un solo receptor local: Claude Code y Copilot CLI con su OTel nativo, y opencode también con el nativo, sin plugin: su OTel no lleva el uso de la compactación (tampoco en la rama `dev`), pero sale exacto restando lo recibido al total de `session.get`. Límites de esa resta: no dice el modelo si se configura `agents.compaction.model`, y junta con la compactación otras llamadas auxiliares, como los títulos. La pérdida con el daemon parado se evita si el puerto es del sistema y no del daemon: launchd en macOS y sockets de systemd en Linux (los dos probados; en Linux, en un contenedor desechable, con las herramientas reales, un modelo simulado y un receptor de prueba). El servicio necesita `StartLimitIntervalSec=0`, para que varias caídas seguidas no lo dejen parado. WSL sin systemd queda como el puerto sin proteger; en Windows tendría que tenerlo el supervisor (probado en *Viabilidad por sistema*). La clave de una llamada en los ficheros internos no viene en OTel (en Claude Code es `message.id`, salvo en la compactación, que usa `requestId`; en Copilot CLI y opencode, el id de la fila): las dos fuentes no se pueden cruzar por clave.

**Herramientas parecidas** (código o documentación leídos, no ejecutados): [AixleHQ/flow](https://github.com/AixleHQ/flow/blob/HEAD/docs/design/agent-telemetry.md) recibe por OTLP los tres harnesses y Codex, con Copilot CLI por `http://`; [DEVtheOPS/opencode-plugin-otel](https://github.com/DEVtheOPS/opencode-plugin-otel) hace un plugin de opencode v2 que emite OTel desde `session.step.ended`, sin tratar la compactación; [KB1SLN-Labs/agent-observability](https://github.com/KB1SLN-Labs/agent-observability) usa el OTel de Claude Code y Codex.

## Viabilidad por sistema (2026-12-23)

> Condición de entrada de F4 (D215). Herramientas reales contra un modelo simulado, sin cuentas ni gasto: `tools/otlp-viability/suite.py`. Se comparan las llamadas servidas con las recibidas. Claude Code 2.1.345, Codex 0.169.0, Copilot CLI 1.0.124, opencode 2.5.0. El receptor de la tabla es el de prueba (`rx/`); con el de Forge, en *Con el receptor de Forge*.

| Herramienta | macOS | Linux | Windows | WSL con systemd | WSL sin systemd |
|---|---|---|---|---|---|
| Claude Code | ✅ | ✅ | ✅ | ✅ | ✅ |
| Codex (terminal) | ✅ | ✅ | ✅ | ✅ | ✅ |
| Copilot CLI | ✅ | ✅ | ✅ | ✅ | ✅ |
| opencode | ✅ | ✅ | ✅ | ✅ | ✅ |
| VS Code, agentes Copilot y Local | sin probar | ✅ (contenedor) | sin probar | sin probar | sin probar |
| VS Code, agentes Codex y Claude | sin probar | sin probar | sin probar | sin probar | sin probar |

✅ = ninguna llamada perdida en los casos exigidos. CI de GitHub, 2026-12-23: 20 de 20 casos como se esperaba en cada sistema (17 sin pérdida y los 3 de control, que pierden como se espera); Windows, tres veces seguidas. El puerto lo guarda launchd en macOS, systemd en Linux y WSL con systemd, y el guardián en Windows y WSL sin systemd.

Casos en los que no se puede perder nada: `kill` (receptor muerto antes de cada mensaje), `crash` (muerto justo tras el mensaje, mientras se cierra la sesión) y `long` (mensajes de 12 s con el receptor muriendo cada 1,5 s). Más allá de lo exigido: `slow` (45 s sin atender) y `exit` (lo mismo con la sesión ya cerrada). En Copilot CLI, fichero normal y fichero renombrado a mitad (`rotate`; desde el 2026-12-24, `truncate`: lo lee y lo vacía Forge). `plain` es el control: puerto cerrado 15 s, y ahí **se espera** perder llamadas en todos los sistemas.

**Con el receptor de Forge** (`FORGE_RECEIVER=1`, 2026-12-24; las mismas versiones, y con las trazas de Codex activadas)

| Sistema | Comprobación | Resultado |
|---|---|---|
| Linux, systemd 249 (contenedor) | La batería entera, leyendo el diario | ✅ 20 de 20 casos como se esperaba |
| macOS, Linux y WSL con systemd | La batería entera, en la CI: `gh workflow run otlp-viability.yml -f receiver=forge` | ✅ 20 de 20 en cada uno |
| Windows y WSL sin systemd, con el guardián de Forge | La misma, con un caso más: nada en marcha, y lo arranca un hook `SessionStart` de Claude Code | ✅ 21 de 21 en cada uno |
| Windows Server 2025 con dos distros sin systemd, red NAT | `two-distros.ps1`: Forge en los tres, WSL apagado y un terminal abierto en cada distro; después, un envío marcado a cada uno | ✅ puertos 47318, 47319 y 47320, cada uno con su id; cada diario tiene solo lo suyo |
| Lo mismo, red *mirrored* | `networkingMode=mirrored` en `.wslconfig` y `wslinfo --networking-mode` (WSL 3.0.5, Windows 10.0.26100) | ❌ el runner no entra: error 0x803b0015 y `none`. Queda para el Windows 11 de P4.5 |
| Windows y Linux | `TestUpdateTwiceUnderTraffic`: dos actualizaciones seguidas con un envío cada 20 ms y el mismo guardián, desde esta versión y desde el CLI 0.6.0 | ✅ nada perdido; solo queda apartado el binario desde el que corre el guardián |
| Los mismos y macOS | `internal/guard`: receptor muerto cinco veces, receptor que no arranca y renovación del guardián | ✅ nada perdido |
| Linux, systemd 249, 252 y 255 (contenedores) | `TestReceiverServiceEndToEnd`, con envíos cada 50 ms: `kill -9` cinco veces, relevo a otra versión con la señal de `forge update` y reinstalar sin cambios, también con el receptor parado 4 s | ✅ nada perdido; la espera más larga, 0,5 s tras `kill -9` y menos de 40 ms en el relevo |
| Los mismos | Binario que falla siempre al arrancar, 30 s con conexiones | ✅ el puerto no se cierra (unos 120 arranques) y, al reponer el binario, atiende solo. Sin `RestartSec` eran unos 500 arranques por segundo |
| Linux (ext4 en WSL2) | Sincronizar el diario en cada petición (`BenchmarkAppend`) | 1,4 ms cada una; 26 ms con 20 a la vez. No hace falta agruparlas |

**Lo que enseñó la batería**
- Se probaron tres guardianes. (1) El receptor vuelve a abrir el puerto: pierde 4 de 4 en `crash`. (2) El guardián le presta el puerto abierto: bien en macOS y WSL, pero en Windows el puerto queda atado al proceso muerto («The parameter is incorrect»); soltándolo con `NtSetInformationFile` seguían fallando opencode (0 llamadas) y algún relevo. (3) **El guardián acepta la petición y la entrega al receptor, reintentando**: el elegido.
- macOS y Linux guardan una conexión aunque el cliente ya se haya ido; **Windows la descarta**. Allí alguien tiene que aceptar al instante: el guardián.
- **Cuánto silencio aguantan**, con un mensaje de 12 s y la sesión cerrada al acabar: Claude Code recibe todo con el receptor mudo hasta 14 s y pierde la llamada con 18 y 30 s (2 de 2 en cada uno); Codex llega con todos. Cada herramienta espera su primer envío y, si se cierra sin respuesta, no manda el último. De ahí el requisito de volver en menos de 2 s cuando el puerto lo guardan launchd o systemd. Con el guardián elegido no se pierde nada ni con 30 s (8 de 8).
- Con el puerto prestado, `exit` con Codex perdió 1 llamada en una ejecución de WSL sin systemd; no se repitió en 28 intentos. Con el guardián elegido no ha vuelto a pasar.

**Comprobaciones sueltas**

| Harness | Comprobación | Resultado |
|---|---|---|
| Codex 0.169.0 | Sesión reanudada dos veces con compactación automática | ✅ 5 de 5 llamadas |
| Codex | La carpeta no va en los logs, pero sí en las trazas (`cwd` del span `run_sampling_request`), sin texto | ✅ |
| Codex | El registro con tokens no lleva id propio: la clave es conversación, `event.timestamp` (ms) y tokens | ⚠️ |
| Codex | Hooks de usuario | ❌ no se ejecutan hasta que la persona los aprueba en `/hooks` |
| Copilot CLI 1.0.124 | Vaciar el fichero cuatro veces con la sesión abierta | ✅ 4 de 4, sin huecos |
| Copilot CLI | Cortarlo con Ctrl-C o SIGTERM | ✅ 3 de 3 |
| Copilot CLI | Matarlo con `kill -9` | ❌ pierde la última llamada (2 de 3) |
| Copilot CLI | Hook `sessionStart` | ❌ lleva `initialPrompt`, texto de la persona (D4). `agentStop` y `sessionEnd` dan sesión y carpeta sin texto |
| Copilot CLI | **Telemetría fijada por la empresa** (`/etc/github-copilot/managed-settings.json`, en un contenedor) con destino propio, o apagada | ❌ **Forge no recibe nada** (0 de 1 en cada caso; tampoco con `COPILOT_OTEL_EXPORTER_TYPE=file`) |
| Copilot CLI | Política de empresa que no fija destino | ✅ 1 de 1 |
| opencode 2.5.0, Windows (CI, 2026-12-24) | `opencode service stop` a los 4 s de acabar un mensaje | ⚠️ sale sin enviar los spans pendientes, que manda cada 5 s: según la máquina, pierde casi todas las llamadas o ninguna, también con el receptor de prueba. Esperando 10 s, 48 de 48 casos bien |
| VS Code 1.151.1, agente Copilot | Solo con sus ajustes, receptor muerto antes de cada mensaje; contenedor Linux y modelo simulado | ✅ 3 de 3, con repo, rama y carpeta |
| VS Code, agente Local | Igual | ✅ 2 de 2 |
| VS Code, agente Local | Rama en su telemetría | ✅ `github.copilot.git.branch` en el span `invoke_agent` |
| VS Code, agente Local | Futuro (documentación oficial, no probado) | ⚠️ marcado como obsoleto; se retira en febrero de 2027 |
| VS Code | Distinguirlo de Copilot CLI | ✅ `service.namespace = vscode.agent-host`; `service.name` es `github-copilot` en el agente Copilot y en el CLI, y `copilot-chat` en el agente Local |
| VS Code, agente Copilot | Hooks de usuario en `~/.copilot/hooks/` | ✅ se ejecutan y dan la carpeta |
| Codex | Versión de la herramienta | ✅ `app.version` en cada evento |
| VS Code + Copilot CLI | Con la variable de Copilot CLI puesta para el usuario, VS Code la hereda y escribe una copia de la llamada en el fichero | ⚠️ se descarta por `gen_ai.conversation.id` |

**Sin probar**
- VS Code con una cuenta real: modelos de Copilot, y los agentes Codex y Claude (P4.2d).
- Que la variable de Copilot CLI sobreviva a un reinicio de verdad de un Mac y de un Windows (P4.3b). Lo demás, en *Activación tras instalar y actualizar*.
- WSL con red *mirrored*, donde Windows y la distro comparten `127.0.0.1` (P4.5). VS Code con Remote-WSL (P4.2d).
- La batería con las versiones publicadas después de las de la tabla. Sus señales sí se han mirado, en Linux (*Captura en Linux*).

## Política de empresa y otros destinos (2026-12-24)

A quién hace caso cada herramienta si Forge no es el único que le dice adónde enviar. Las cuatro de terminal contra el modelo simulado, en un contenedor Linux desechable: `tools/otlp-viability/policy.py`. Claude Code 2.1.345, Codex 0.169.0, Copilot CLI 1.0.124 y opencode 2.5.0.

| Harness | Comprobación | Resultado |
|---|---|---|
| Claude Code | `managed-settings.json`, o un fichero de `managed-settings.d/`, con otro destino: gana a los ajustes de la persona | ✅ Forge no recibe nada |
| Claude Code | `managed-settings.json` que apaga la telemetría (`CLAUDE_CODE_ENABLE_TELEMETRY=0`) | ✅ no envía nada |
| Claude Code | `managed-settings.json` que habla de otra cosa | ✅ Forge recibe |
| Claude Code | Las variables de sus ajustes ganan a las del shell, y `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`, a la general | ✅ |
| Claude Code | `settings.json` con una coma final o un comentario | ❌ lo ignora entero, sin decir nada. Con BOM, lo lee |
| Codex | `/etc/codex/managed_config.toml` con otro destino, o con los exportadores a `none`: gana a `config.toml` | ✅ Forge no recibe nada |
| Codex | `managed_config.toml` que habla de otra cosa | ✅ Forge recibe |
| Codex | `config.toml` con BOM | ✅ lo lee |
| Codex 0.100.0, 0.120.0, 0.140.0 y 0.160.0 | Con `tool_result = { max_bytes = 0 }` en `[otel]`, arranca y envía | ✅ |
| Copilot CLI | Con `OTEL_EXPORTER_OTLP_ENDPOINT` ajeno y `COPILOT_OTEL_FILE_EXPORTER_PATH`, solo escribe en el fichero | ❌ el destino de la persona se queda sin nada: Forge no pone la suya |
| opencode | `OTEL_EXPORTER_OTLP_ENDPOINT` en el shell que arranca el servicio | ✅ el servicio lo hereda y exporta allí |
| opencode | Con otra en la configuración del servicio (`service set env`) | ⚠️ el servicio, que es quien informa del uso, hace caso a su configuración; quien lo llama, a su shell |
| opencode | `opencode run` con el servicio parado | ❌ no lo arranca ni lee su configuración: el uso no llega. Con él en marcha (lo arranca una ventana, y sigue al cerrarla), sí |
| opencode | Arrancar el servicio escribe una contraseña en `service.json` | ⚠️ `unset env` la deja |

**Con la configuración que escribe Forge** (`TestRealTools` de `cli/internal/harnesscfg/tools`, en el mismo contenedor): llega una llamada de Claude Code, Codex y opencode al receptor, con el aviso de carpeta de Claude Code, y la de Copilot CLI a su fichero, con la variable tomada de `~/.profile`; reaplicar no para el servicio de opencode, y con una respuesta en curso se aplaza y la respuesta acaba; `codex mcp add` y `codex features enable` con lo de Forge puesto, y al quitarlo queda lo de Codex y nada de Forge. El bloque del shell, probado en `sh`, `bash`, `zsh` y `fish`.

## Activación tras instalar y actualizar (2026-12-24)

El CLI publicado (0.6.0), instalado con su `forge setup`, se actualiza solo porque el servidor pide una versión más nueva y activa las herramientas; después se desinstala y se instala de cero. Con el servicio del sistema y las cuatro herramientas de terminal de verdad (Claude Code 2.1.345, Codex 0.169.0, Copilot CLI 1.0.124, opencode 2.5.0), contra el modelo simulado y un servidor de Forge falso: `TestActivationEndToEnd` de `cli/internal/update`. En CI, `gh workflow run otlp-viability.yml -f what=activation`; Linux, en `ci.yml`.

| Sistema | Comprobación | Resultado |
|---|---|---|
| Linux (Ubuntu, CI), macOS (Intel y Apple Silicon, CI), Windows Server (CI), WSL con y sin systemd (CI) | Sin ejecutar ningún comando de `forge`: la versión nueva corre, el puerto atiende, cada herramienta apunta a Forge, VS Code sin el exportador a fichero, y llega un uso de cada herramienta de terminal | ✅ en los seis |
| Los mismos | Desinstalar deja los ficheros de la persona como estaban antes de Forge, byte a byte | ✅ en los seis |
| Los mismos | Instalar de cero con `forge setup --yes`: llega un uso de cada herramienta | ✅ en los seis |
| WSL sin systemd | El daemon del 0.6.0 pasa a la versión nueva, lanza el guardián y sale; el guardián lanza el siguiente, que activa | ✅ 5 s después de actualizarse |
| WSL con y sin systemd (CI) | Tras `wsl --shutdown`, en una sesión nueva: variable de Copilot CLI, puerto y un mensaje de Copilot CLI y otro de Claude Code (`after-restart.sh`) | ✅ |
| Linux con systemd (contenedor, sin *linger*) | Lo mismo tras arrancar el contenedor de cero y abrir una sesión de login | ✅ |
| macOS (CI) | Con la variable quitada de la sesión, launchd carga el agente, como al iniciar sesión, y un programa nuevo de la sesión la tiene | ✅. No prueba el orden de un arranque de verdad |
| opencode 2.5.0, Linux | Su servicio, tras cerrar la única ventana (`behavior.py opencode-window`) | ✅ sigue en marcha 15 min después, y `opencode run` llega. Solo se escapa el uso de quien no ha abierto ninguna ventana desde que arrancó el equipo o desde que Forge lo configuró, que lo para |

**Proceso de fondo de Codex** (0.169.0, `codex_background.py`), con la interfaz abierta y con ella cerrada antes de activar:

| Sistema | Al cerrar la interfaz | Cerrar y abrir | Tras `codex app-server daemon restart` |
|---|---|---|---|
| Linux, macOS y Windows | Queda `codex app-server` | ❌ no llega | ✅ llega |
| Windows, con permisos de administrador | No queda nada | ✅ llega | La orden falla: «start the Windows daemon from a non-elevated terminal». No hace falta |

## Comportamientos que el diseño da por hechos (2026-12-23)

Herramientas reales contra el modelo simulado, en macOS: `python3 tools/otlp-viability/behavior.py`. Claude Code 2.1.345 y opencode 2.5.0.

| Harness | Escenario | Comprobación | Resultado |
|---|---|---|---|
| Claude Code | claude-sequence | `event.sequence` lo llevan todos los eventos (`user_prompt`, `plugin_loaded`…), no solo `api_request` | ✅ |
| Claude Code | claude-sequence | Es del proceso: `/clear` abre otra sesión y sigue la cuenta; reanudar en otro proceso la empieza en 0 con la misma sesión | ✅ |
| opencode | opencode-restart | `service set env` para el servicio aunque el valor sea el mismo, y corta con error la respuesta en curso; `unset env`, igual; `get env` no | ✅ |
| Claude Code | claude-sequence | Un comando local (`/context`, `/cost`) envía `user_prompt` sin llamar al modelo; `assistant_response` solo sale si el modelo contesta | ✅ |
| opencode | opencode-totals | `session.get` da la hora de creación de la sesión (`time.created`) | ✅ |
| opencode | a mano | `session.active` trae la sesión también mientras compacta en primer plano; en segundo plano, no (*Captura en Linux*) | ✅ |
| opencode | a mano | Una sesión bifurcada (`session.fork`, `run --fork`) empieza con total 0 y su propia hora de creación | ✅ |
| opencode | a mano | El span `LLM.compile` llega antes de que el modelo conteste (a los 3 s, con una respuesta de 12 s) | ✅ |
| systemd 252 (Debian 12, contenedor) | a mano | Un servicio que falla al instante deja el `.socket` en `failed` (`trigger-limit-hit`) tras 20 intentos y el puerto cerrado. Con `TriggerLimitIntervalSec=0` y 1 s de espera antes de salir, sigue abierto | ✅ |
| launchd, macOS 15 Intel (CI, 2026-12-24) | a mano | Con `inetdCompatibility` no frena los relanzamientos, con `ThrottleInterval` de 1, 2, 3, 5 o sin él: un programa que sale al instante arranca de 240 a 340 veces en 8 s, y uno muerto con `kill -9` vuelve en 0,02 a 0,3 s | ✅ |
| launchd, macOS 15 Intel y 26 Apple Silicon (CI, 2026-12-24) | a mano | En la cola del puerto caben 128 conexiones sin atender; la siguiente no se rechaza, espera. Recién desinstalado, el puerto no se puede abrir durante un rato aunque nadie escuche | ✅ |
| opencode | opencode-restart | `session.active` está vacío si opencode está libre y trae la sesión que responde | ✅ |
| opencode | a mano | Una ventana abierta y libre vuelve a arrancar el servicio sola en menos de 5 s y sigue funcionando | ✅ |
| opencode | opencode-totals | `SessionCompaction.compact` sale en cada mensaje, compacte o no; solo si compacta lleva dentro un span `LLM.compile` (también en la automática, comprobada a mano). En segundo plano lo lleva `SessionCompaction.background` | ✅ |
| opencode | a mano | En reposo también envía spans (56 en 75 s, ninguno `LLM.compile`); un mensaje, 1.037 spans y 480 KB, con un `LLM.compile` que lleva la sesión | ✅ |
| opencode | opencode-totals | Dos compactaciones en una sesión: total − llamadas − compactaciones anteriores = lo que gastó cada una | ✅ |

## Nombres y uniones de las señales (2026-12-24)

Lo que decide la lista blanca y las tablas de `architecture/12-telemetry.md`. **Visto**: ejecutado a mano en Linux, contra un modelo simulado y con la configuración en una carpeta temporal. **Leído**: en el código instalado, sin ejecutar.

| Harness | Comprobación | Resultado |
|---|---|---|
| Codex 0.169.0 | Con `trace_exporter`, una conversación en tres procesos (`exec` y dos `resume`), con herramienta y compactación automática: el registro con tokens llega sin `traceId`; `run_sampling_request` lleva `cwd` y no la conversación; `codex.sampling`, de su misma traza, lleva `conversation.id` | Visto, 5 de 5 spans |
| Codex 0.169.0 | Con un subagente (`spawn_agent`), las dos conversaciones van en la misma traza y sus `run_sampling_request` se solapan. `turn_id` en ese span es igual a `turn.id` en su `codex.sampling`, y cada conversación tiene el suyo | Visto, 3 de 3 spans |
| Codex 0.169.0 | Carpeta de cada llamada, por conversación y hora: 5 llamadas caen dentro de un `run_sampling_request`; las otras 4, tantas como spans `codex.compaction`, fuera, y la toman del anterior | Visto, 9 de 9 |
| VS Code 1.151.1, agente Local (Copilot Chat 0.79.0) | Sus nombres no son los del agente Copilot: `copilot_chat.copilot_usage_nano_aiu` y `gen_ai.usage.cache_creation.input_tokens`; no tiene `initiator` ni tipo de petición. El esfuerzo va dentro de `copilot_chat.request.options`, un JSON que puede llevar código (`prediction`): `reasoning.effort`, `output_config.effort` o `reasoning_effort`. `gen_ai.agent.name` es el nombre interno de la petición: `summarizeConversationHistory…` al compactar y `tool/runSubagent-<nombre>` en un subagente | Leído; el esfuerzo en `reasoning.effort`, visto en ficheros de 0.78 |
| VS Code 1.151.1, agente Local | Otros dos subagentes suyos se llaman `searchSubagentTool` y `executionSubagentTool`. Al repetir una petición le pone delante `retry-`, `retry-error-` o `retry-server-error-`. Una llamada cancelada trae `gen_ai.response.finish_reasons = ["cancelled"]`; una que falla, `error.type`; ninguna de las dos, tokens | Leído |
| VS Code 1.151.1, agente Local | El span `chat` y su `invoke_agent` van en la misma traza, pero no siempre con la misma `gen_ai.conversation.id`: una forma de compactar no pasa la conversación, y entonces el `chat` lleva el id de la sesión de VS Code | Leído |
| VS Code 1.151.1, agente Local | Ejecuta hooks: lee `~/.copilot/hooks` y, según `chat.useClaudeHooks`, `~/.claude/settings.json`; `chat.useHooks` los apaga. Convierte el `agentStop` de Copilot en `Stop` y lo lanza al acabar la respuesta, con `hook_event_name = Stop`, `session_id`, `transcript_path` y `cwd`. En un subagente lanza `SubagentStop`. No tiene equivalente de `sessionEnd` | Leído |
| VS Code 1.151.1, agente Local | Sin conversación conocida, el span de una llamada con clave de Anthropic o de Gemini sale sin `gen_ai.conversation.id` | Leído |
| VS Code 1.151.1, agente Local | Con el exportador a fichero, escribe todas sus métricas acumuladas cada 10 s, haya algo nuevo o no, en una línea con `scopeMetrics` | Leído |
| VS Code 1.151.1, Agent Host | Quién paga. A Codex le pone siempre su proxy de Copilot (`model_providers`). A Claude, `ANTHROPIC_BASE_URL` hacia su proxy, salvo con un modelo del grupo Anthropic: entonces Claude hereda el entorno del proceso, con el `ANTHROPIC_BASE_URL` que hubiera. A los dos, y al motor de Copilot, `OTEL_RESOURCE_ATTRIBUTES` con `service.namespace = vscode.agent-host` | Leído |
| Claude Code 2.1.345 | `anthropic.custom_base_url` es `true` con `ANTHROPIC_BASE_URL` y `false` sin ella; `anthropic.provider` es `firstParty` en los dos casos | Visto, sin salir a la red |
| Codex 0.169.0 | El recurso de sus logs lleva el `service.namespace` de `OTEL_RESOURCE_ATTRIBUTES` | Visto |
| VS Code 1.151.1, agente Local | El span `invoke_agent <nombre>` lleva en su nombre el del agente, que puede haber puesto la persona | Leído |
| VS Code 1.151.1, agente Local | `github.copilot.git.repository` es la URL del remoto, no `owner/name`; una SSH llega como `https://<host o alias>/owner/name`. `gen_ai.provider.name` es `github` y, con una clave de Anthropic o de Gemini, `anthropic` o `gemini`. Con una de OpenAI, OpenRouter, xAI o Azure sigue siendo `github`, y se nota en que trae `server.address`: con un modelo de GitHub no lo pone | Leído |
| Copilot CLI 1.0.117 y 1.0.124 | Con un proveedor propio (`COPILOT_PROVIDER_BASE_URL`), el span `chat` lleva en `gen_ai.provider.name` el de `COPILOT_PROVIDER_TYPE` (`openai`, `anthropic`). Solo trae `github.copilot.nano_aiu` si la respuesta del modelo incluye `copilot_usage` | Visto: 1.0.117, sin él, 2 de 2 no lo traen; 1.0.124, con él, 28 de 28 lo traen |
| Copilot CLI 1.0.49 | Sin proveedor propio, `gen_ai.provider.name` es `github`, como dice la referencia de GitHub. Con cuenta real, sin comprobar (P4.2d) | Leído |
| VS Code 1.151.1, agente Local | Con `COPILOT_OTEL_FILE_EXPORTER_PATH` y sin política de empresa, exporta solo al fichero, aunque sus ajustes digan otra cosa. Esos ajustes son de ámbito `application`: no se aplican desde los de máquina de un remoto | Leído |
| VS Code 1.151.1, Agent Host y agente Local | Un `OTEL_EXPORTER_OTLP_ENDPOINT` en el entorno gana al destino de sus ajustes. `COPILOT_OTEL_ENDPOINT` gana solo en el agente Local; en el Agent Host cede ante el del ajuste | Leído |
| VS Code 1.151.1, Agent Host | `chat.agentHost.otel.otlpProtocol` solo se aplica si viene de una política | Leído |
| Claude Code | Manda `request_status` (`cancelled` o `failed`) desde la 2.1.349 | Leído; `cancelled`, visto en 2.1.358 |
| Claude Desktop | Usa `service.name = claude-code-desktop`, y en `service.version`, la versión de la aplicación | Leído |

### Captura en Linux

Señales de las cuatro herramientas de terminal, enteras, con y sin fallos, en WSL2 y contra el modelo simulado, sin cuentas: la versión fijada y la última publicada el 2026-12-24. Cada llamada servida llega una vez y con sus tokens, salvo las cortadas y, en opencode, la compactación y el título. Lo que usa Forge es igual en las dos versiones, salvo las llamadas cortadas de Claude Code.

| Harness | Comprobación | Resultado |
|---|---|---|
| Codex 0.169.0 | Cada llamada cae dentro de un `run_sampling_request` o de un `codex.compaction` de su conversación, también con herramientas, subagente, `/compact` y dos sesiones a la vez en carpetas distintas. El span sale cuando acaban las herramientas de la llamada | ✅ 47 de 47 |
| Codex 0.169.0 y 0.180.0 | Cerrar y abrir la interfaz no activa la telemetría: queda un `codex app-server` con la configuración anterior. Tras `codex app-server daemon restart`, llega | ✅ |
| Codex 0.169.0 | `input_token_count` incluye la escritura de caché: copia el `input_tokens` de la API, y la guía de OpenAI resta de ahí la lectura y la escritura. Los números llegan unos como texto y otros como entero | ✅ visto lo primero; leída la guía |
| Codex 0.169.0 | Con `log_user_prompt` apagado, `codex.tool_result` trae el comando y su salida; con `tool_result = { max_bytes = 0 }`, solo el comando. El recurso trae el nombre del equipo | ⚠️ se filtra |
| Codex 0.169.0 | La interfaz pide un título con otra `conversation.id` | ✅ |
| opencode 2.5.0 y 2.6.7 | Compacta en segundo plano: `LLM.compile` cuelga de `SessionCompaction.background` y puede llegar en un envío anterior. El gasto entra en el total al generar el resumen, aunque el siguiente mensaje no lo use; el `SessionCompaction.compact` que lo aprovecha sale sin `LLM.compile`. Mientras tanto, la sesión no sale en `session.active` | ✅ |
| opencode 2.5.0 y 2.6.7 | Total − llamadas = lo servido en las cuatro formas de compactar, sumando a la entrada de `session.get` la caché y a la salida el razonamiento | ✅ |
| opencode 2.5.0 | `SessionStep.attempt` dura hasta que acaban las herramientas de la llamada: 5,1 s con 0,02 s de modelo | ⚠️ |
| Claude Code 2.1.345 | En una sesión interactiva hay llamadas de título (`generate_session_title`), con tokens y coste | ✅ |
| Claude Code 2.1.358 | Una llamada cortada a mitad llega con `request_status = cancelled` y la salida estimada (1 token de 39); en 2.1.345 no llega. Cortada antes de responder, no llega en ninguna | ⚠️ |
| Copilot CLI 1.0.124 | El `agentStop` de un subagente trae en `sessionId` un id que no sale en ningún span; el de la sesión va en `parentAgentId` (visto con un solo nivel). El `initiator` de sus llamadas es `sub-agent` | ✅ |
| Copilot CLI 1.0.124 | Un subagente puede lanzar a otro. En el `agentStop` del segundo, `parentAgentId` es el id del primero, no el de la sesión; el de la sesión está en `transcriptPath` (`…/session-state/<sesión>/events.jsonl`). Los spans de los tres llevan la conversación de la sesión | ✅ |
| Copilot CLI 1.0.124 | Un hook lleva `bash` (macOS y Linux) y `powershell` (Windows), y `timeoutSec` (texto de su ayuda). Con `& '<ruta>' hook <nombre>`, PowerShell 7.4.2 pasa la entrada al binario byte a byte, con tildes | ✅ en Linux; PowerShell 5.1, en la CI de Windows |
| Copilot CLI 1.0.124 | Exporta a un solo sitio: al fichero si tiene su variable y no `COPILOT_OTEL_EXPORTER_TYPE`; si no, por OTLP (texto de su ayuda) | Leído |
| Copilot CLI 1.0.124 | Una llamada sin tokens falló (`error.type`, 7) o se cortó (`gen_ai.response.finish_reasons = ["interrupted"]`, 2) | ✅ 9 de 9 |
| opencode 2.5.0 | Un `SessionStep.attempt` sin tokens falló (`error.type`, 4) o se cortó (`effect.fiber.interrupted`, 2) | ✅ 6 de 6 |
| Copilot CLI 1.0.124 | `copilot -p "/compact"` no lanza `agentStop` ni `sessionEnd`. En una sesión interactiva, sin comprobar | ⚠️ |
| Copilot CLI 1.0.124 | Con la sesión abierta y quieta, escribe en su fichero 14 métricas (`"type":"metric"`) cada 60 s, siempre las mismas, y ningún span. `OTEL_METRIC_EXPORT_INTERVAL` no lo cambia | ⚠️ las métricas no cuentan como actividad |
| Copilot CLI 1.0.124 | `subagentStop` trae la respuesta y `preCompact`, las instrucciones de la persona | ❌ no se usan |

### Traducidas por Forge

Claude Code, Codex, Copilot CLI y opencode contra el modelo simulado, con el receptor de Forge y `forge hook` en sus hooks, en WSL2 el 2026-12-24: `python3 tools/otlp-viability/fixtures.py <destino>`. Las versiones fijadas son los fixtures de `cli/internal/translate`; las últimas pasan los mismos tests (`FORGE_FIXTURES`).

| Harness | Comprobación | Resultado |
|---|---|---|
| Claude Code 2.1.345 y 2.1.358 | Cada llamada servida es un uso, con sus tokens y su carpeta: herramienta, subagente, compactación a mano y automática, reanudar, `/clear`, cambio de carpeta, títulos y sugerencias. Solo faltan las cortadas a mitad: en 2.1.358 llega una, estimada | ✅ 39 de 41; en 2.1.358, 40 de 41 |
| Claude Code 2.1.345 y 2.1.358 | Los mismos tokens que en sus transcripts, llamada a llamada. De más, solo los títulos, las sugerencias y la cortada | ✅ |
| Claude Code 2.1.345 y 2.1.358 | Un subagente con `isolation: worktree` sale con la carpeta de su worktree, y quien lo lanza, con la suya | ✅ |
| Claude Code 2.1.345 y 2.1.358 | `request_id` falta si la respuesta del modelo no trae la cabecera `request-id`, acabe o se corte. Con ella, una llamada cortada a mitad lo lleva (2.1.358; en 2.1.345 no llega) | ✅ |
| Claude Code 2.1.345 y 2.1.358 | Un hook con `args` lanza el binario sin shell, con espacios y `$` en su ruta: saltan `SessionStart`, `CwdChanged` y `SubagentStart`, y la carpeta llega | ✅ en Linux; sin probar en Windows |
| Claude Code 2.1.355 | Sin `args`, la orden de un hook va a un shell, que en un Windows sin Git Bash es PowerShell (texto de su esquema de ajustes). Allí, una ruta entre comillas seguida de argumentos es un error de sintaxis (probado con `pwsh`) | ⚠️ Forge usa `args`, que existe desde la 2.1.139 |
| Codex 0.169.0 y 0.180.0 | Cada llamada servida es un uso, con sus tokens y la carpeta de su conversación: herramienta, subagente, dos sesiones a la vez, reanudar, compactación a mano y automática, y el título. Solo falta la cortada | ✅ 34 de 35 |
| Copilot CLI 1.0.124 y 1.0.129 | Cada llamada servida es un uso, con sus tokens y su carpeta: herramienta, subagente, uno lanzado por otro, compactación a mano y automática, y reanudar. Solo faltan las cortadas, que llegan sin tokens | ✅ 38 de 40; en 1.0.129, 37 de 39 |
| Copilot CLI 1.0.124 y 1.0.129 | Los mismos tokens, esfuerzo e iniciador que en su base de datos, llamada a llamada, y los mismos créditos cuando el modelo simulado los da como la API de Copilot. En una compactación, la base de datos no guarda el esfuerzo | ✅ |
| Copilot CLI 1.0.124 | Una respuesta de 80 s, con una pasada cada 15 s: sus 5 llamadas esperan y salen con su carpeta al acabar | ✅ 5 de 5 |
| Copilot CLI 1.0.124 y 1.0.129 | Forge vacía el fichero con dos sesiones abiertas (`suite.py copilot truncate`) | ✅ 8 de 8 en Linux, vaciado 3 veces; sin probar en macOS, Windows y WSL |
| Copilot CLI 1.0.124 | Forge vacía el fichero con una sesión abierta en la que nadie escribe, aunque lleguen métricas, y cuenta el mensaje siguiente (`suite.py copilot quiet`, con 70 s de espera) | ✅ 2 de 2 en Linux; sin probar en macOS, Windows y WSL |
| Copilot CLI 1.0.124 | Lo mismo en una sesión interactiva, con los 5 min de verdad y una pasada cada 30 s | ✅ vaciado a los 330 s, tras 5 tandas de métricas, y otra vez cada vez que llegan más; 2 de 2 en Linux |
| VS Code, agente Copilot | Imitado con Copilot CLI, que comparte motor, enviando por el puerto con `service.namespace = vscode.agent-host`. No es una captura de VS Code | ✅ 4 de 4 |
| Claude Code 2.1.358 y Codex 0.180.0 | De lo que usa Forge, lo único distinto es `request_status` en la llamada cortada | ✅ |
| opencode 2.5.0 y 2.6.7 | Los usos de cada sesión suman su total de `session.get`, en tokens y coste: herramienta, subagente, reanudar, fallos, cancelar, cambiar de carpeta y compactar a mano dos veces, sin haber elegido modelo, automática y en segundo plano. Sin compactar solo falta el título | ✅ 17 casos |
| opencode 2.5.0 y 2.6.7 | En segundo plano, un resumen ya preparado que se sustituye por otro cuenta, y el nuevo es otra compactación. Sustituye si detrás de él hay más texto que el 40 % del contexto útil, o si el anterior falló (leído en el código de 2.5.0) | ✅ |
| opencode 2.5.0 y 2.6.7 | Una que se corta a mitad, para sustituirla o porque se para el servicio, trae su `LLM.compile` (y `effect.fiber.interrupted`, visto en 2.5.0), y no suma al total. Una cuya llamada falla (400), tampoco | ✅ |
| opencode 2.5.0 y 2.6.7 | Si el resumen no sigue la plantilla, opencode lo pide otra vez en el mismo span; si tampoco vale, la compactación falla, y las dos llamadas suman al total | ✅ |
| opencode 2.5.0 y 2.6.7 | Los spans llegan como mucho 5 s después de acabar | ✅ |
| opencode 2.5.0 | `opencode api` arranca el servicio si está parado, y si está en marcha pero no contesta en unos segundos, lo mata y arranca otro (una respuesta en curso muere con `ECONNRESET`). Con `--server <dirección>` y `OPENCODE_PASSWORD` no arranca ni reinicia nada: falla, a los 6 s si nadie contesta. La contraseña la da `opencode service get password`; `service status` y `service get` no arrancan nada | ✅ |
| opencode 2.5.0 y 2.6.7 | `session.get` no trae `model` si la sesión se creó sin elegirlo (`opencode run` sin `-m`), ni en las de sus subagentes: responde el de `opencode.json`. El span de cada llamada sí dice cuál fue | ✅ |
| opencode 2.5.0 y 2.6.7 | `session.move` cambia `location.directory` y deja un span `SessionMove.move` sin `session.id`. Con la sesión libre se mueve al momento; con una respuesta en marcha, al acabar el paso (3 s después del span en la prueba, en 2.5.0), y hasta entonces `session.get` da la carpeta anterior | ✅ |
| opencode 2.5.0 | Con una sesión borrada, `session.get` contesta `SessionNotFoundError` y acaba con código 1. `time.busy` y `time.idle` dicen cuándo empezó y acabó de responder; compactar en segundo plano no los mueve | ✅ |
| opencode 2.5.0 | El traductor contra el servicio de verdad, con el `PATH` mínimo de launchd: una sesión con herramienta, subagente y tres compactaciones, con el servicio parado a mitad (Forge no lo arranca); otra automática, y una empezada antes de activar la telemetría | ✅ suman el total; la última, menos lo anterior |
| opencode 2.5.0 | Lo mismo sin elegir modelo, cambiando de carpeta y con el servicio parado por la persona justo entre dos preguntas de Forge | ✅ suman el total, y el servicio sigue parado |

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
