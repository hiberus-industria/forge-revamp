# Sondas de comportamiento de los harnesses

> Registro vivo (D113). Las dudas sobre Claude Code, Copilot CLI, opencode y Codex se comprueban con sondas. Las pruebas activas lanzan sesiones reales con un modelo económico y esfuerzo bajo en un directorio temporal. Solo se extraen metadatos (tipos, claves, contadores de tokens e identificadores), nunca texto (D4).

## Cómo se usa

```
python3 tools/harness-probe/probe.py --list          # escenarios
python3 tools/harness-probe/probe.py all             # escenarios activos, con consumo
python3 tools/harness-probe/probe.py copilot turns   # uno
python3 -B tools/harness-probe/probe.py copilot latest  # última llamada de la BD local, sin peticiones
python3 -B tools/harness-probe/probe.py opencode openai  # BD v2 existente, sin peticiones
python3 -B tools/harness-probe/probe.py codex local  # historiales existentes, sin peticiones
python3 -B tools/harness-probe/probe.py codex semantics  # medidas y relaciones existentes
python3 -B tools/harness-probe/probe.py codex lifecycle  # propietarios, copias y fechas
python3 -B tools/harness-probe/probe.py codex vscode  # canales y coincidencias por ID, sin peticiones
python3 -B tools/harness-probe/probe.py codex copilot  # medición antes y después de un envío manual
python3 -B tools/harness-probe/probe.py codex turns  # tres turnos reales con ChatGPT
python3 -B -m unittest discover -s tools/harness-probe -v  # muestras locales, sin peticiones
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
| VS Code 1.150.0 + Codex 0.170.0 (Windows) | vscode | [Agent Host con ChatGPT](#chat-nativo-de-vs-code-con-codex-paquete-5) registra una llamada en el rollout y el archivo de Copilot sigue vacío | ✅ | 2026-12-14 |
| OpenCode 2.5.1 (Windows) | openai | [Seis llamadas con ChatGPT](#opencode-con-chatgpt-y-validación-de-ingesta-paquete-6), incluida una compactación y una llamada de un subagente | ✅ | 2026-12-14 |
| Codex 0.177.4 (Windows y WSL 2) | local, semantics, lifecycle | [Reanudación entre clientes y lectura en dos sistemas de archivos](#cli-interactiva-reanudación-y-wsl-2). Respuestas simuladas en localhost | ✅ | 2026-12-14 |
| Codex 0.177.4 (Windows) | local, semantics | [Extensión oficial de VS Code → Desktop](#de-la-extensión-oficial-de-vs-code-a-desktop) con ChatGPT, dos turnos y un hilo | ✅ | 2026-12-14 |

## Codex · fuentes de consumo en Windows (issue #1, paquete 1)

**14-12-2026.** La muestra de Desktop y la extensión procede de historiales de usuario existentes. La prueba controlada se hizo con `codex exec` y ChatGPT. Las versiones de la tabla son las que constan en `session_meta.cli_version` al crear el hilo. Una actualización posterior del cliente puede cambiar los campos a mitad del archivo.

| Cliente | Versión registrada | `originator` | `source` | Archivos (comprimidos) | Registros de consumo |
|---|---|---|---|---:|---:|
| Desktop | 0.163.0-alpha.10.2 a 0.174.0-alpha.17 | `Codex Desktop` | `vscode` | 6 (3) | 1.084 |
| Extensión oficial de VS Code | 0.162.0-alpha.17.2 a 0.171.0-alpha.13.2 | `codex_vscode` | `vscode` | 12 (11) | 2.946 |
| CLI no interactiva | 0.177.4 | `codex_exec` | `exec` | 1 (0) | 4 |

Recuento en una sola pasada, incluidos los registros heredados. Los hilos activos siguen creciendo. La sonda `codex local` examina explícitamente `thread_source = user` en `CODEX_HOME` o `~/.codex`. Queda fuera de `all`. Para `.jsonl.zst` usa Python 3.14 o, con versiones anteriores, Node con `createZstdDecompress` (probado con Python 3.12 y Node 24). No escribe historiales descomprimidos.

### Comprobaciones reproducibles

- **CLI.** `codex turns` usa `gpt-6-luna` con esfuerzo bajo, entorno de solo lectura y dos `exec resume` por ID. Respuesta breve, listado del directorio y respuesta breve dieron **1 + 2 + 1** llamadas. Las tres ejecuciones compartieron hilo y archivo. Las cuatro respuestas tenían identificadores distintos. La suma de sus entradas y salidas fue 54.561 y 108, igual que los contadores finales de `turn.completed` de la última ejecución. No sumar los acumulados de cada reanudación.
- **Archivo.** Tras la prueba, se archivó solo el hilo temporal mediante `thread/archive` del app-server de la CLI. Se repitió la lectura. El archivo pasó de `sessions/` a `archived_sessions/` sin alterar identificadores ni medidas. El archivado es una comprobación separada, no lo ejecuta la sonda automática.
- **Desktop y extensión.** Para repetir la comparación, crear un hilo local por cliente en una carpeta de prueba, anotar la versión y repetir los tres pasos de la CLI, reabriendo el hilo antes del último. Ejecutar `codex local` antes y después, evitando actividad simultánea. Para la prueba cruzada, reanudar únicamente un hilo de prueba desde otro cliente y comprobar si conserva el hilo y las respuestas anteriores. No modificar hilos de trabajo.
- **Sin acceso a historiales reales.** Los tests usan `tools/harness-probe/testdata/codex/sessions` con una raíz `CODEX_HOME` propia. Son extractos reales reducidos a claves permitidas, identificadores sustituidos y fechas y ordinales sintéticos. Incluyen una bifurcación y una sesión antigua sin modelo en la llamada.

### Qué implica para el recolector

1. Las tres variantes observadas permiten **un lector común de rollouts**. Buscar `rollout-*.jsonl` y `rollout-*.jsonl.zst` en ambas carpetas. `session_meta.model_provider` fue `openai` en los 19 archivos. `source` por sí solo no distingue Desktop de la extensión. Estos campos no demuestran el tipo de suscripción.
2. La unidad candidata es `token_usage_record.payload.usage` por `response_id`. Un turno puede incluir varias respuestas. No contar además `event_msg.token_count`, `turn_token_usage` o `thread_token_usage`. No hace falta recurrir al total de SQLite en estas muestras.
3. Hubo 905 registros de Desktop y 2.871 de la extensión sin `payload.model`. En todos ellos se encontró `turn_context.model` con el mismo `turn_id`. Conservar ese contexto entre lecturas incrementales.
4. Una bifurcación de la extensión copiaba 23 registros del hilo indicado por `forked_from_id`. Coincidían `response_id`, `thread_id`, `turn_id`, modelo y medidas. De los 4.034 registros quedaron 4.011 respuestas distintas. Evaluar `codex` + `response_id` para D110. Usar la ruta o el ID del hilo que contiene la copia duplicaría el consumo.

**Límites.** No se ha probado la CLI interactiva, el paso de un mismo hilo entre interfaces ni una sesión nueva controlada en cada interfaz gráfica. Solo estaba registrada la distro interna de Docker, sin entorno WSL de desarrollo. La raíz alternativa se probó con fixtures. El paquete 2 verificará la semántica de los contadores, cambios de modelo, compactación y subagentes. El chat nativo de VS Code se estudia aparte.

## Codex · semántica y lectura concurrente (paquete 2)

**14-12-2026 · Windows.** `codex semantics` analiza sin peticiones los rollouts de usuario y subagentes de trabajo. Se excluyen las revisiones internas. Recuento de una pasada posterior al paquete 1 sobre las mismas versiones, con el hilo activo en crecimiento y una prueba adicional de CLI 0.177.4. Las cifras son registros leídos, incluidas las copias de bifurcaciones. No son un total facturable.

| Comprobación | Resultado |
|---|---|
| Desglose de 4.086 registros | 4.080 con caché de lectura y 2.840 con razonamiento. En todos, caché ≤ entrada, razonamiento ≤ salida, entrada + salida = total. Sin escrituras de caché positivas. |
| Acumulados | La suma de medidas individuales por turno coincidió en cada paso con `turn_token_usage.total_tokens`. En dos archivos el primer acumulado de hilo ya excedía la primera llamada. Los incrementos posteriores coincidieron. |
| Cambio de modelo | 3 transiciones. Cuando la llamada incluye modelo coincidió con el contexto de su turno. Sin modelo en la llamada se pudo recuperar en todos los casos. |
| Compactación | 17 marcas (5 Desktop, 12 extensión). En las 17, `compaction_response_id` y `latest_token_usage_record.response_id` coincidieron con el consumo inmediatamente anterior. En 4, la compactación abrió el turno y su `turn_context` llegó después. |
| Subagente | Hilo padre con 3 llamadas y 41.093 tokens brutos. Hilo hijo con 1 llamada y 13.553 tokens. El hijo tenía su propio `thread_id` y el enlace `session_meta.source.subagent.thread_spawn.parent_thread_id`. Ambos usaron `gpt-6-luna` con esfuerzo bajo. |
| Inicio de turno | `task_started.turn_attribution.turn_trigger` dentro del payload distingue `composer`, `edit_user_message`, `send_user_message_async_question` y `exec` en la muestra. El hijo también tenía `exec`, por lo que la relación entre hilos tiene prioridad. |

**Ejemplo de D111.** En el extracto de cambio de modelo, 180.330 de entrada incluyen 179.584 de caché y 388 de salida incluyen 133 de razonamiento. Al separar los componentes quedan 746 de entrada, 179.584 de lectura, 255 de salida y 133 de razonamiento. Suman 180.718, el total de la fuente.

**Reproducción.** `codex semantics` solo lee y avisa si faltan muestras. Para obtener la del hijo se usó una única sesión temporal de `codex exec` con ChatGPT, `--ignore-user-config -m gpt-6-luna -c model_reasoning_effort="low" -c agents.max_threads=1 -c agents.max_depth=1 --sandbox read-only --skip-git-repo-check`. Se pidió lanzar un único subagente del mismo modelo y esfuerzo, responder OK sin herramientas y esperar su fin. Este escenario manual no se repite en `all`. Las compactaciones y los cambios de modelo proceden de sesiones previas, sin forzar consumo adicional.

Los extractos de `tools/harness-probe/testdata/codex-semantics` conservan solo los campos de la sonda. En `rollout-switch.jsonl` se conservan las primeras llamadas de dos turnos y se omite el acumulado de hilo porque se han eliminado llamadas intermedias. Identificadores y fechas sintéticos.

**Escritura concurrente.** Con el lector estándar de Python en Windows, renombrar el fichero abierto devolvía el error 32. Con acceso compartido de lectura, escritura y borrado, las pruebas temporales permiten terminar una línea cortada entre bytes de UTF-8 y renombrar el fichero con el lector abierto. La pasada conserva su límite inicial y la siguiente ve los nuevos registros completos. Se rechazan truncados durante la lectura y tramas Zstandard incompletas. La prueba usa un escritor controlado y la sonda de Python, no el daemon Go. Véase [el diseño de lectura y traducción](../architecture/04-acl.md#codex--diseño-del-recolector-issue-1-paquete-2).

### Verificación del recolector Go (paquete 3)

**14-12-2026 · Windows, Go 1.26.12.** Desde `cli/`, ejecutar `go test -cover ./internal/collect/codex`. Pasaron las diez pruebas con un 90,6 % de cobertura de sentencias. Usan las muestras de los paquetes 1, 2 y 2B, directorios temporales y una base de estado de Forge desechable. Para 2B se añaden proveedor, modelo y desglose sintéticos a una copia en memoria porque la sonda solo conserva los totales. Se comprueban 19 respuestas propias y 323.252 tokens en ocho archivos. Los tres registros heredados quedan fuera.

Con el descriptor Go abierto se pudo añadir una línea, archivar el archivo y sustituirlo. La lectura respetó el límite inicial. Se verificaron también la espera del LF, del contexto y de la marca de compactación entre pasadas, el rechazo de Zstandard incompleto y la reanudación del ejecutor con su cursor guardado.

Una lectura local adicional de 24 archivos produjo 4.196 eventos distintos válidos según el contrato, con 18 compactaciones, un consumo de subagente y una llamada pendiente en el hilo activo. Es una instantánea del historial en crecimiento. No hubo peticiones al modelo ni envíos a Forge. El envío al servidor se verifica en el paquete 4.

### Ingesta local de Codex (paquete 4)

**14-12-2026 · Windows.** Se tomó el archivo de usuario más reciente de cada origen con `model_provider = openai`. Se proyectó la lista blanca del recolector, se seudonimizaron las rutas y los identificadores y se ejecutó el daemon con su propia base de estado temporal. El cliente Go obtuvo los canales de la API local y envió los lotes comprimidos por HTTP. La API usó identidades de prueba y PostgreSQL 15 en Testcontainers. Se repitió la ingesta con una base de estado vacía contra la misma API para forzar la relectura completa.

| Origen del archivo | Aceptadas | Duplicadas al releer | Compactaciones incluidas | Tokens brutos |
|---|---:|---:|---:|---:|
| Codex Desktop | 523 | 523 | 3 | 62.908.789 |
| CLI (`codex_exec`) | 3 | 3 | 0 | 41.093 |
| Extensión oficial (`codex_vscode`) | 310 | 310 | 1 | 66.643.482 |

Los recuentos corresponden a llamadas completas del mes en esas instantáneas. Las sumas del recolector y de PostgreSQL coincidieron. Todos los costes y créditos reportados quedaron nulos. Se reutilizaron historiales existentes sin lanzar consultas al modelo ni enviar datos al servidor de Hiberus. La prueba temporal no requiere que el servicio instalado use esta rama.

Para repetir la parte automatizada con las muestras versionadas, ejecutar `go test ./internal/daemon -run TestCodex` desde `cli/` y `pnpm exec vitest run test/integration/ingest.test.ts test/integration/pricing.test.ts test/integration/valuation.test.ts` desde `server/` con Docker disponible. El [ejemplo de Desktop](../../contracts/examples/valid/codex-desktop.json) enlaza la salida de la cola de Go y la entrada de la API. Se comprueba también el descarte de otro proveedor y la imputación a tarifa API con un modelo de precio conocido (decisión del 15-12-2026).

### Chat nativo de VS Code con Codex (paquete 5)

**14-12-2026 · Windows, VS Code 1.150.0, Copilot Chat 0.78.0 y extensión OpenAI 26.51209.41427.** La [documentación de VS Code](https://code.visualstudio.com/docs/agents/run/agent-harnesses) distingue la integración de la extensión y el agente integrado en VS Code. El manifiesto de la extensión declara `openai-codex`. La prueba manual en Chat → Codex → ChatGPT produjo un archivo nuevo de Agent Host. El origen se comprobó en el archivo, no por el nombre de la pestaña.

| Comprobación | Observación |
|---|---|
| Una consulta con GPT-6-Luna y esfuerzo bajo | `originator = vscode_agent_host`, `source = vscode`, `cli_version = 0.170.0`, `model_provider = openai`. Faltaba `thread_source`. |
| [Muestra anonimizada](../../tools/harness-probe/testdata/codex/sessions/rollout-agent-host.jsonl) | Una respuesta con 38.981 tokens de entrada, 5 de salida y 0 de caché y razonamiento. Modelo y esfuerzo en `turn_context`. Sin disparador de usuario, `initiator` queda nulo. |
| Recolector Go en lectura local | Una llamada en la primera lectura, cero nuevas con el cursor y una al releer desde cero. Sin registros malformados. |
| Copilot Chat | `~/forge/telemetry/vscode/copilot-chat.jsonl` tenía 0 bytes antes y después. Solo es evidencia de esta prueba con ChatGPT. El selector de Copilot indicaba «Upgrade». |

**Cambios en el mismo hilo.** La sonda encontró cuatro cambios de esfuerzo entre turnos con consumo en 12 historiales de la extensión y uno de Agent Host. En una prueba separada con `codex app-server` 0.177.4, una raíz temporal y respuestas simuladas en localhost, iniciar un hilo y reanudarlo dos veces conservó la secuencia `low → medium → low`. La CLI rechazó cambiar de proveedor al reanudar. Las pruebas de Go simulan la transición entre proveedores, el cambio de modelo, los ajustes heredados de un antecesor y una lectura intermedia con consumo pendiente.

El [selector de VS Code](https://github.com/microsoft/vscode/blob/c1c08d4bc39acf595a956a93846b9cd257d466af/src/vs/platform/agentHost/common/codexModelSelection.ts#L10-L25) utiliza `openai` para ChatGPT y `vscode-proxy` para Copilot. Su [lector de rollouts](https://github.com/microsoft/vscode/blob/c1c08d4bc39acf595a956a93846b9cd257d466af/src/vs/platform/agentHost/node/codex/codexRolloutMetadata.ts#L103-L129) combina la cabecera con `thread_settings_applied` y el contexto de cada turno. En los historiales examinados, los 1.106 ajustes tenían identificador de hilo y 8 pertenecían a antecesores. Forge ignora estos últimos.

#### Control con destino Copilot y Fusion

**15-12-2026 · Windows, VS Code 1.150.0, Chat nativo → Copilot → Copilot Fusion → Standard.** Con el resto de consultas detenidas, se anotaron el tamaño y la huella del final del archivo de Copilot Chat, el número de historiales de Codex y la ausencia inicial de `~/.copilot/session-store.db`. Tras una única petición mínima se ejecutó `probe.py copilot latest`. Esta sonda lee la última fila por ID en modo de solo lectura. Por sí sola no identifica desde dónde se hizo la petición.

- La interfaz mostró `Copilot Fusion (hawk-redtail)` y 0,1 créditos. La nueva base de datos (esquema 11) contenía una sola llamada con `model = hawk-redtail`, `reasoning_effort = medium`, `initiator = user` y 131.374.000 nano-AIU. El fichero de Copilot Chat mantuvo el tamaño y la huella del final. No hubo historiales nuevos de Codex.
- El recolector Go de la rama produjo un evento válido `copilot_cli + github-copilot` con la rama correcta y 0,131374 créditos. De 20.886 tokens de entrada, 8.704 eran de caché. De 17 de salida, 10 eran de razonamiento. El contrato separó 12.182 de entrada, 8.704 de caché, 7 de salida y 10 de razonamiento. Se obtuvieron cero eventos nuevos con el cursor y el mismo evento desde cero.
- Esta prueba solo cubre la ruta de Fusion observada con esfuerzo Standard. Para probar `codex + vscode-proxy` hay que elegir **Codex** como destino y **Copilot** como proveedor en el selector de modelos.

#### Prueba con licencia de Copilot

**Resultado (15-12-2026).** En Codex Agent Host 0.170.0 se observó un hilo con un turno y una respuesta de `vscode-proxy` (GPT-6-Luna, esfuerzo bajo). No había claves de créditos, AIU o coste en `usage`. Durante la medición no aparecieron spans de chat ni variaron las filas o los nano-AIU de Copilot CLI. Tampoco hubo IDs comparables al revisar el hilo. La muestra no permite verificar el cargo de GitHub ni descartar solapamientos en otras versiones.

La relectura encontró 36.454 tokens de entrada, 0 de lectura y 36.451 de escritura de caché, 5 de salida y 0 de razonamiento. La escritura positiva sin duración hizo fallar la primera sonda y pausaba todo el recolector. Como en Copilot CLI, separamos la escritura de la entrada y la agrupamos en `cacheWrite5m`. Así se conservan los 36.459 tokens originales (3 + 36.451 + 5). El contador agregado no indica cuánto duró la caché.

Con la [muestra reconstruida a partir del informe](../../tools/harness-probe/testdata/codex/sessions/rollout-proxy.jsonl), de identificadores y fechas sintéticos, el daemon respeta los canales del servidor. Una lista antigua con solo ChatGPT envía 9 eventos y descarta 3. Con ambos canales envía los 9 de ChatGPT, los 3 de `vscode-proxy` (dos por cambio de proveedor) y un span independiente de Copilot Chat que conserva sus créditos. Releer con el cursor no repite eventos. El [ejemplo compartido](../../contracts/examples/valid/codex-copilot.json) conecta la salida del daemon con la ingesta idempotente de la API.

**Créditos calculados (16-12-2026).** En VS Code 1.151 con Codex 0.170.0, una respuesta simulada con `copilot_usage.total_nano_aiu` no dejó ese dato en el registro de tokens, los eventos RPC ni las señales OpenTelemetry observadas. Para la muestra de Luna y la [tarifa de Copilot](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing) comprobada ese día, el cálculo es `(3 × 0,10 + 36.451 × 0,125 + 5 × 0,50) / 1.000.000 / 0,01 = 0,4559175` créditos. El evento conserva las medidas originales y el servidor identifica las unidades calculadas. El importe facturado sigue sin verificarse.

##### Revisar el hilo guardado sin realizar otra petición

En el mismo perfil de Windows, ejecutar desde la raíz de la rama actualizada:

```powershell
.\tools\harness-probe\copilot-probe.cmd --existing
```

La sonda busca hilos de Agent Host de un turno con respuestas propias de `vscode-proxy`, incluidos los archivados. Si hay varios, muestra sus horas locales de última modificación. Repetir con `--existing N` usando el número correspondiente. Se puede añadir `--report docs/research/codex-copilot-result.md` para crear un informe nuevo. Compartir solo el bloque del informe, junto con la versión de VS Code y el modelo seleccionado.

El informe separa proveedor, contadores y facturación. Muestra los seis campos aunque alguno falte, sea nulo o resulte incoherente. El modo histórico cruza los IDs con el archivo actual de Copilot Chat. No puede recuperar los cambios de la base de Copilot CLI durante una medición pasada.

##### Realizar una prueba nueva

Usar Windows local con Forge configurado y una cuenta que pueda seleccionar modelos de Copilot dentro del destino Codex. Mantener la configuración habitual de Forge. En particular, no activar `chat.agentHost.otel.*` ni la captura de contenido. Evitar otras consultas durante la medición.

1. Antes de abrir el hilo, ejecutar desde la raíz de la rama actualizada en PowerShell **una** de estas opciones. El lanzador busca el Python incluido con Codex o Python 3.10 o superior. Si falta la telemetría de Copilot Chat, cancelar con Ctrl+C y verificar primero la configuración y las rutas. La sonda respeta `CODEX_HOME`, `FORGE_HOME` y `COPILOT_HOME`.

   ```powershell
   # Para compartir el resultado por mensaje
   .\tools\harness-probe\copilot-probe.cmd

   # Para guardarlo en un archivo nuevo que se pueda incluir en un commit
   .\tools\harness-probe\copilot-probe.cmd --report docs/research/codex-copilot-result.md
   ```

2. En la vista **Chat** de VS Code, abrir una conversación **nueva**, elegir **Codex** como destino y **Copilot** en el selector de modelos. Usar Luna con esfuerzo bajo u otro modelo económico. Si aparece «Upgrade», detenerse.
3. Enviar una sola vez «Responde solo OK, sin herramientas». Esperar 15 segundos tras la respuesta y pulsar Intro en la consola sin archivar la conversación.
4. Compartir solo el bloque del informe por mensaje o revisar el Markdown generado y subirlo a la rama. Incluir la versión de VS Code y el modelo elegido en el mensaje o en el documento. No adjuntar historiales ni archivos de telemetría. La sonda no envía datos ni ejecuta Git.

   ```powershell
   # Solo si se ha elegido guardar y compartir el Markdown
   git add -- docs/research/codex-copilot-result.md
   git commit -m "docs(research): record Codex usage through Copilot" -- docs/research/codex-copilot-result.md
   git push origin HEAD:feat/1-codex-opencode-openai-ingestion
   ```

La sonda cuenta las respuestas propias del nuevo hilo y busca nombres de campos de créditos, AIU o coste en `token_usage_record.payload.usage`. No trata el saldo de la cuenta como consumo. Examina los spans de chat añadidos al archivo de Forge y la variación de filas y nano-AIU de Copilot CLI si hay base de datos. Estos últimos son agregados de la ventana temporal y por sí solos no identifican una llamada.

Un ID de respuesta común con un span de consumo positivo indica un posible doble registro. La ausencia de coincidencias, los ficheros rotados o la falta de IDs dejan el cruce sin verificar. Un span candidato puede carecer de otros campos obligatorios para el recolector. Detectar `vscode-proxy` no confirma que se ingiera el consumo ni habilita el canal. Para analizar un cambio de proveedor dentro del mismo hilo, usar después la sonda histórica `codex vscode`.

### De la extensión oficial de VS Code a Desktop

**14-12-2026 · Windows, Codex 0.177.4, ChatGPT, `gpt-6-luna` con esfuerzo bajo.** Se creó un hilo en la pestaña **Codex** de VS Code y se envió una petición mínima. Desktop lo mostraba abierto en otra aplicación incluso tras cambiar de conversación en la extensión. Al cerrar la ventana de VS Code se pudo continuar el mismo hilo desde Desktop y completar un segundo turno.

El historial conservó `originator = codex_vscode`, proveedor `openai`, dos turnos completados y dos respuestas propias distintas. La cabecera indica el origen del hilo y no permite inferir la interfaz de cada petición. Con una copia temporal de los metadatos permitidos, se reprodujo la escritura en dos pasos, cortando tras el primer `task_complete`. El recolector Go obtuvo una llamada en cada paso, cero al repetir y los mismos dos eventos al releer desde cero. Totales de Forge: 6.931 tokens de entrada sin caché, 27.904 de caché, 10 de salida y 0 de razonamiento.

El otro hilo de prueba, creado desde **Chat** con `vscode_agent_host` (0.170.0), conservaba una respuesta y el perfil `active_permission_profile.id = vscode-workspace` definido por Agent Host. Desktop avisó de que no podía cargar ese perfil al abrir otra conversación. Es compatible con ese hilo, pero no se verificó su reanudación. El perfil no aparecía en el hilo de la extensión. No se modificaron permisos ni se añadieron estos campos a la ingesta.

### CLI interactiva, reanudación y WSL 2

**14-12-2026 · Codex 0.177.4.** Se ejecutaron los clientes reales con perfiles temporales, modelo `gpt-6-luna`, esfuerzo `low` y un servidor local de respuestas sintéticas. Se usó un proveedor de prueba sin credenciales. La comprobación cubre los metadatos y el recolector antes del filtro de canales. No prueba la autenticación de ChatGPT en WSL ni la transferencia entre ventanas gráficas.

| Prueba | Resultado |
|---|---|
| Windows · CLI interactiva → `codex exec resume` → `app-server` con `thread/resume` → `codex resume` interactivo | Un historial con `source = cli`, cuatro respuestas propias, cuatro IDs y el mismo hilo. Forge obtuvo 49 tokens de entrada, 8 de caché, 8 de salida y 4 de razonamiento. |
| WSL 2 · CLI Linux → reanudación con `exec` → dos reanudaciones con `app-server` | Cuatro respuestas propias. Forge obtuvo 46 tokens de entrada, 8 de caché, 8 de salida y 4 de razonamiento. Se verificó el directorio de trabajo POSIX. |
| Lector Go nativo de Linux | Se probaron `~/.codex`, una raíz alternativa y el historial de Windows en `/mnt/c`. Las medidas coincidieron con las de cada fuente. En cada caso se leyeron cuatro llamadas, cero nuevas con el cursor y las mismas cuatro desde cero. |

Las respuestas sintéticas variaban la entrada por petición. En Windows hubo cinco peticiones al servidor simulado y cuatro registros de uso en el hilo. Se compararon las medidas con los registros propios del hilo. Para repetir el contraste en un perfil de prueba, apuntar `CODEX_HOME` a ese perfil, ejecutar `codex local`, `codex semantics` y `codex lifecycle` con `probe.py` y comparar el número de originales y sus medidas tras cada reanudación. La distribución temporal se retiró al terminar.

#### ChatGPT en Ubuntu 24.04 y contexto Git entre sistemas

**16-12-2026 · WSL 2, Ubuntu 24.04.5, Codex CLI 0.177.4.** En un repositorio temporal con un commit vacío, rama y remoto de prueba, se inició sesión con ChatGPT. Se ejecutaron `codex exec` y `codex exec resume` en el mismo hilo con `gpt-6-luna`, esfuerzo `low` y sandbox de solo lectura. Se comprobó el lector de la rama en local, sin iniciar el daemon ni enviar eventos al servidor.

| Turno | Entrada sin caché | Lectura de caché | Salida | Total |
|---|---:|---:|---:|---:|
| Inicial | 2.472 | 9.600 | 5 | 12.077 |
| Reanudación | 22 | 12.069 | 5 | 12.096 |
| Total | 2.494 | 21.669 | 10 | 24.173 |

El segundo resumen de la CLI incluía el consumo del primer turno. Los dos registros por respuesta sumaron exactamente el acumulado. Las sondas `codex local`, `codex semantics` y `codex lifecycle` confirmaron dos originales, sin conflictos. El lector Go validó ambos contra el contrato, con proveedor `openai`, coste y créditos nulos. Cada pasada incremental devolvió una respuesta nueva y cero al repetirla. Desde cero se recuperaron los mismos dos identificadores.

**Contexto Git.** El lector de Ubuntu resolvió el repositorio y la rama del hilo real bajo `/home`. Al dirigir el lector de Windows a ese historial mediante `CODEX_HOME` y una ruta UNC de WSL, se conservaron los identificadores y los tokens, pero Windows no resolvió el directorio Linux guardado en el turno.

Para repetir el contraste con las [muestras de Codex](../../tools/harness-probe/testdata/codex/sessions), usar copias de Desktop, extensión, Agent Host y proxy. Asignar a `turn_context.cwd` la ruta de un mismo repositorio con un commit anterior a las muestras, primero en formato Windows y después en formato `/mnt/c/…`. Conservar la antigüedad del archivo de la extensión, cuyo último turno carece de cierre. Ambos lectores recuperaron las mismas cuatro respuestas. Solo se resolvieron repositorio y rama cuando el sistema del lector entendía la ruta registrada. Esta prueba cubre el formato de los historiales. La [prueba posterior con las interfaces gráficas](#interfaces-gráficas-con-un-proyecto-en-wsl-2) cubre el uso real de Desktop y VS Code con un proyecto en Ubuntu.

El recolector consulta una raíz por ejecución, `CODEX_HOME` o `~/.codex`. El daemon de Windows no descubre automáticamente el historial de Ubuntu. Para conservar el contexto Git, conviene ejecutar el lector en el entorno que originó las rutas.

#### Dos daemons en Windows y WSL

**16-12-2026 · Rama en `c576827`, Windows 11 y Ubuntu 24.04 en WSL 2.** Se compilaron los dos binarios de `cmd/forge` sin modificar. Cada proceso usó un perfil temporal vacío, su propio `FORGE_HOME`, un repositorio Git de prueba y su propia cola SQLite. Se ejecutó `login --no-browser` con un proveedor de identidad simulado y los JWT locales de `test/support/jwt.ts`. Dos adaptadores HTTP limitados a `127.0.0.1` pasaron las peticiones de ambos clientes a la misma API de integración (`buildTestApp`) con PostgreSQL 15 temporal y las migraciones de la rama. Sin servicios instalados, consultas a modelos ni envíos al servidor corporativo.

1. Arrancar ambos binarios con `daemon --interval 2s` y esperar el primer heartbeat de cada uno. Se registraron dos identificadores y dos hashes de máquina distintos para una misma persona. La etiqueta de host coincidió. Los sistemas registrados fueron `windows` y `linux` (WSL usa `runtime.GOOS`).
2. Escribir un historial sintético de Codex por entorno en `~/.codex/sessions`, con identificadores de respuesta distintos, proveedor `openai`, un turno cerrado y el directorio de su repositorio. Reutilizar los dos desgloses de tokens de la tabla anterior. PostgreSQL conservó los dos eventos, cada uno con el dispositivo, repositorio, rama y medidas esperados.
3. Copiar cada historial al otro entorno, sin alterar los identificadores. Ambos reenvíos fueron duplicados. Los dos eventos originales conservaron su contexto Git.
4. Entregar a los dos daemons una tercera respuesta idéntica de 105 tokens sin directorio. Esperar a recibir ambas peticiones antes de pasarlas en paralelo a la API. Se registraron una alta y un duplicado. Tras tres pasadas adicionales no hubo más envíos de consumo.

**Control del orden de llegada.** Repetir con una base vacía y entregar primero cada historial al sistema que no puede resolver su ruta. En ambos sentidos, el primer evento guardó repositorio y rama nulos. El reenvío desde el entorno original sí incluía ambos campos, pero la API lo clasificó como duplicado y los campos siguieron nulos (mismo `eventId`, persona y `parserRev`, D114). Esta prueba fuerza una copia entre entornos que el recolector no hace automáticamente.

Cada ejecución terminó con seis envíos, tres eventos únicos, 24.278 tokens, tres duplicados y cero rechazos. Ambas colas quedaron sin pendientes ni eventos en `dead_letter`. Esta prueba cubre la ingesta de Codex entre dispositivos. No comprueba el cruce entre fuentes distintas de Codex y Copilot ni el arranque automático como servicio.

#### Interfaces gráficas con un proyecto en WSL 2

**16-12-2026 · VS Code 1.151.0, Remote-WSL 1.104.7, Ubuntu 24.04.5.** Se abrió un repositorio de prueba bajo el directorio personal de Ubuntu con un commit vacío, rama y remoto de prueba. En cada interfaz se inició un hilo independiente con ChatGPT, `gpt-6-luna`, esfuerzo `low` y una petición breve sin herramientas. Se contrastaron los metadatos de los dos sistemas y se ejecutó el recolector de la rama en local, sin enviar los eventos a Forge.

| Interfaz | Origen y versión de Codex | Historial | Entrada sin caché | Lectura de caché | Salida | Total |
|---|---|---|---:|---:|---:|---:|
| Extensión oficial de VS Code 26.51212.42035 en la distro | `codex_vscode` 0.178.0-alpha.5 | Ubuntu | 2.116 | 9.600 | 5 | 11.721 |
| Chat nativo de VS Code con destino Codex | `vscode_agent_host` 0.170.0 | Ubuntu | 28.722 | 0 | 5 | 28.727 |
| Desktop de Windows con el proyecto abierto por ruta UNC | `Codex Desktop` 0.178.0-alpha.5 | Windows | 3.483 | 11.392 | 5 | 14.880 |
| **Total** | | | **34.321** | **20.992** | **15** | **55.328** |

Ambas rutas de VS Code escribieron en `~/.codex/sessions` de Ubuntu con directorio POSIX. El lector Go de Linux recuperó una respuesta nueva tras cada petición. Repetir con el mismo cursor devolvió cero y empezar desde cero produjo los mismos dos identificadores. Se validaron el contrato, el proveedor `openai`, el modelo, el esfuerzo, los tokens, el repositorio y la rama. En Agent Host, el modelo procede del contexto del turno. Para reproducir la prueba se necesita la extensión instalada en la distro. El destino del chat nativo y el proveedor se seleccionan por separado.

En Desktop se abrió el mismo proyecto mediante `\\wsl.localhost\Ubuntu-24.04\home\<usuario>\<proyecto>` y se creó un hilo local nuevo, sin cambiar el entorno de ejecución del agente. El historial quedó en Windows con `cwd` en formato UNC. El lector Go de Windows resolvió el repositorio y la rama con Ubuntu en ejecución, normalizó la ruta al mismo valor relativo al home que el lector de Linux y conservó `pathKind = windows`. Al repetir la lectura con cursor obtuvo cero eventos nuevos y desde cero recuperó el mismo identificador. Entre las tres respuestas hubo tres identificadores distintos, sin solapamiento entre las dos raíces. No se probó el cambio del agente de Desktop al modo WSL ni la lectura del proyecto con la distro apagada.

La versión 0.178.0-alpha.5 supera el máximo declarado de 0.177.4. Si el historial más reciente de una raíz tiene esa versión, Forge puede marcar la versión como no probada (D104) y seguir leyendo los eventos.

#### Acceso desde Windows con Ubuntu detenido

**16-12-2026 · WSL 2, Ubuntu 24.04.5.** Se tomó como referencia la respuesta anterior de Desktop (14.880 tokens) con el proyecto en `\\wsl.localhost\Ubuntu-24.04\…`. Con VS Code Remote y las terminales cerradas, se detuvo solo Ubuntu mediante `wsl --terminate Ubuntu-24.04`. Se comprobó el estado con `wsl --list --verbose` antes y después de cada pasada del recolector Go de Windows, sin abrir la carpeta desde otra aplicación.

| Pasada | Eventos del hilo de prueba | Estado final de Ubuntu |
|---|---:|---|
| Con el cursor guardado y el hilo sin cambios | 0 | Detenido |
| Desde cero, con resolución de Git por la ruta UNC | 1 | En ejecución |

La segunda pasada produjo el mismo identificador, tokens, repositorio y rama que con Ubuntu en ejecución. La recuperación de históricos desde Windows puede arrancar una distribución detenida al consultar Git. La prueba cubre una distribución instalada que puede arrancar correctamente.

En una prueba independiente se volvió a detener Ubuntu. Al abrir el hilo guardado en Desktop, sin enviar otro turno ni ejecutar el recolector, Ubuntu pasó a estar en ejecución. La interfaz no mostró la rama. Git de Windows rechazó la ruta UNC por propiedad dudosa (`dubious ownership`), mientras que Git de Ubuntu y el lector de metadatos Git de Forge recuperaron la rama correcta. No se modificó `safe.directory`.

#### Desktop con conexión WSL

**16-12-2026 · Desktop 26.1212.4238.0, Ubuntu 24.04.5, Codex CLI 0.177.4.** Tras instalar la distribución y la CLI de Linux, se eligió Ubuntu como distribución predeterminada y se reinició la aplicación. Apareció la pestaña **Configuración → Conexiones → WSL**. Al conectar Ubuntu se comprobó en Linux que `codex app-server` se ejecutaba desde la instalación de esa distribución.

Antes de enviar una petición nueva, el archivo del hilo de la extensión de VS Code tenía una fecha de creación coincidente con el arranque de `app-server`. Conservaba una única respuesta de 11.721 tokens con su hora original. El lector con el cursor anterior volvió a emitir el mismo identificador de evento. La siguiente pasada devolvió cero y la lectura completa de los dos hilos de VS Code conservó los dos identificadores originales. Para distinguir una relectura de una llamada nueva hay que comparar los identificadores de los eventos.

En un chat nuevo se seleccionó **WSL: Ubuntu-24.04 → Elegir proyecto → Nuevo proyecto remoto** y se abrió el mismo repositorio por la ruta Linux `/home/<usuario>/<proyecto>`. Desktop mostró la rama. Se envió una única petición con ChatGPT, `gpt-6-luna` y esfuerzo `low`. La sonda `python3 tools/harness-probe/probe.py codex local` detectó en Ubuntu un historial de Desktop con una respuesta. La cabecera indicó `originator = Codex Desktop`, `source = vscode`, `cli_version = 0.177.4` y proveedor `openai`.

El recolector Go de Linux emitió un evento válido con 13.772 tokens de entrada, cero de caché y 5 de salida (13.777 en total), ruta POSIX, repositorio y rama correctos. La siguiente lectura con cursor devolvió cero eventos. El lector de Windows no recibió la respuesta. Al releer desde cero las dos raíces, el proyecto sumó tres identificadores en Ubuntu (54.225 tokens) y uno en Windows (14.880), todos distintos. Las cuatro pruebas gráficas sumaron 69.105 tokens. El entorno del agente determina dónde buscar el historial incluso cuando la aplicación y la carpeta de trabajo son las mismas. Las comprobaciones se hicieron en local, sin enviar los eventos al servidor.

## Codex · ciclo de vida (paquete 2B)

**14-12-2026 · Windows, Codex CLI y app-server 0.177.4, ChatGPT, `gpt-6-luna` con esfuerzo bajo.** Prueba de integración por el protocolo local de Codex y Git. Se usaron dos proyectos y dos repositorios temporales A y B con un commit vacío, una carpeta sin Git, un worktree de A y siete hilos desechables. Se verificaron los efectos en disco, sin automatizar la interfaz de Desktop. El traspaso entre local y worktree se reprodujo cambiando `cwd` en los turnos. El borrado y la recreación del worktree se hicieron con Git. No se validó la limpieza automática de la aplicación.

### Matriz de operaciones reales

| Operación reproducible | Observación |
|---|---|
| Iniciar en A, renombrar con `thread/name/set`, comprobar con `thread/read` | Cambió el nombre y se conservó la misma respuesta con el mismo instante, hilo y medidas. |
| Crear proyectos A y B con `project/create`. Asignar A, cambiar a B y quitar con `thread/metadata/update` y `projectId` vacío | El identificador de proyecto cambió como se pidió. El turno posterior a cambiar a B siguió en A hasta cambiar la carpeta. Quitar el proyecto mantuvo el directorio. |
| Enviar turnos con `turn/start` en carpeta sin Git y después en B | Secuencia de directorios A, A, sin Git, B, B. La cabecera siguió en A. El repositorio de A no sirve para los otros turnos. |
| Cambiar B de `main` a `feature-probe` con el chat abierto | El reflog situó una llamada en B antes del cambio y otra después. La carpeta se mantuvo estable. La rama de cabecera no sigue los cambios. |
| Bifurcar en B con `thread/fork` y lanzar un turno en original y copia antes de esperar ambos | Ambos terminaron con respuestas distintas. En modo `paginated` el hijo referenciaba el historial previo sin duplicar registros de consumo. |
| Bifurcar el hijo en un worktree creado con `git worktree add --detach` y crear rama después | Nuevo hilo y consumos propios. El primer turno tuvo HEAD desacoplado y la cabecera Git carecía de rama. Después de crear `worktree-probe`, el reflog registró el cambio. |
| Mantener el mismo hilo y pasar del worktree a A y de vuelta | `turn_context.cwd` siguió la secuencia worktree, worktree, A, worktree. El ID del hilo no cambió. |
| Archivar y desarchivar mediante `thread/archive` y `thread/unarchive` | Cambia la carpeta del historial. Se conservan las respuestas y sus fechas, incluso con dos segmentos del mismo hilo. En el ensayo del paquete 2 se comprobó también que el padre y su subagente acabaron archivados con sus 3 y 1 llamadas. |
| Retirar el worktree archivado, restaurar el hilo sin carpeta y recrear el worktree | Los 5 consumos del hilo y sus directorios persistieron sin cambios. El historial local de la rama anterior no queda garantizado por recrear la ruta. |
| Editar a partir del penúltimo turno con `thread/revert` y enviar un reemplazo con `turnTrigger=edit_user_message` | En `paginated` se conservó el archivo con 5 llamadas y apareció otro del mismo hilo con la sexta. El servidor rechazó `thread/revert` en `legacy`. |
| Interrumpir tras el primer fragmento de respuesta con `turn/interrupt` y reintentar | Un `turn_aborted` sin medida en ese intento y una respuesta nueva con medida en el reintento. Esto no demuestra que las interrupciones sean gratuitas. |
| Reanudar desde otra interfaz con `codex exec resume` | Se conservó el ID de app-server y las dos respuestas anteriores. La CLI añadió una tercera. No se probó el salto gráfico Desktop ↔ extensión. |
| Renombrar físicamente B y continuar en su ruta nueva | Las rutas anteriores se conservaron. Solo el nuevo turno apuntó a la nueva ubicación. El remoto del repo de prueba se mantuvo. |
| Abrir con `runtimeWorkspaceRoots` de A y B | El servidor confirmó dos raíces. La cabecera tenía dos y el turno un único `cwd` en A. No hay un reparto de uso por carpeta en el registro. |
| Abrir con `historyMode=legacy`, bifurcar en worktree y volver a bifurcar en A | El primer hijo tenía dos cabeceras y el nieto tres. Primero figura el titular, después los antecesores. Las tres copias heredadas conservaban respuesta, hilo, turno y medidas con otra fecha. |
| Eliminar originales de prueba con `thread/delete` conservando sus bifurcaciones | En `legacy` desapareció el original y sobrevivieron dos copias de su respuesta con fechas diferentes. En `paginated` se rechazó el borrado mientras había referencias. Después de retirar los descendientes se pudo borrar el padre. |

### Relectura y límites

La sonda `codex lifecycle` es de solo lectura y requiere selección explícita. Solo presenta recuentos. Para repetir la comprobación sin conversaciones reales, ejecutar los tests de Python indicados al principio. Los ocho extractos de `tools/harness-probe/testdata/codex-lifecycle` proceden de los siete hilos antes del borrado. Se sustituyeron identificadores, horas y rutas conservando el orden y las relaciones. Los extractos se limitan a los campos que necesita esta prueba.

La relectura en orden normal, inverso y con los archivos repetidos produjo el mismo mapa de **19 respuestas originales, 323.252 tokens brutos registrados**, con fechas y directorios idénticos entre pasadas. Las 3 copias con fecha cambiada no suman. Al excluir el original `legacy` se obtuvieron 18 respuestas y una referencia sin original, aunque quedaban dos copias. Este total corresponde a los registros disponibles, no a una cuota de suscripción. Una eliminación antes de la primera lectura puede hacer irrecuperable el instante real y, con él, la imputación histórica.

El ensayo comprueba la fuente y el criterio de selección de la sonda. Queda para el recolector Go probar la persistencia del cursor, `gitctx` y la relectura del daemon con estos casos. Los proyectos, hilos, repositorios y worktree creados para la prueba se retiraron al finalizar.

## OpenCode con ChatGPT y validación de ingesta (paquete 6)

**14-12-2026 · Windows.** Tras conectar OpenAI mediante ChatGPT en OpenCode Desktop 2.5.1 se usó el CLI 2.5.1 incluido en la aplicación. La base de datos v2 estaba inicialmente sin llamadas. En un repositorio temporal vacío se lanzó `opencode run --standalone --archived -m openai/gpt-6-luna#low` con una respuesta mínima. Se reanudó el mismo hilo con `-s` para pedir un único subagente general sin herramientas. Después se solicitó la compactación con `opencode api session.compact --param sessionID=<id> -d '{}'` y se esperó al estado final.

La sonda `python3 -B tools/harness-probe/probe.py opencode openai` abre SQLite en solo lectura y muestra agregados por versión. Respeta `OPENCODE_DB` y `XDG_DATA_HOME`. Se ejecuta explícitamente y queda fuera de `all`. Para comparar en una máquina con historial, medir antes y después sin actividad simultánea. El acceso mediante ChatGPT se conoce por la configuración de la prueba. El registro de consumo solo acredita el proveedor.

| Medida en la muestra | Resultado |
|---|---|
| Proveedor, modelo y variante | Las seis llamadas registran `openai`, `gpt-6-luna` y `low`. |
| Origen | 2 `user`, 2 `agent` (una tras `synthetic`), 1 `subagent` con `parent_id` de la raíz y 1 `compaction`. |
| Entrada, caché leída, salida, razonamiento | 18.721, 8.320, 224 y 178 tokens respectivamente. Sin escritura de caché. |
| Desglose | En dos llamadas la caché supera la entrada y el razonamiento supera la salida. Los cuatro campos ya están separados. Restarlos de nuevo produciría cantidades negativas. |
| Compactación | `status = completed` sin `time.completed`. Se usa `time.created` y se deja la duración nula. 5.351 tokens de entrada y 155 de salida. |
| Coste de origen | `cost = 0` en las seis filas. Se conserva como dato reportado y los créditos quedan nulos. Desde la migración `0015` el servidor calcula el coste a tarifa API. |

La [muestra SQL](../../cli/internal/collect/opencode/testdata/opencode-openai.sql) contiene solo claves permitidas, identificadores y directorio sustituidos y fechas desplazadas en bloque. `go test ./internal/collect/opencode -run TestOpenAIProbe` desde `cli/` prueba la lectura incremental y contrasta una llamada con el [ejemplo del contrato](../../contracts/examples/valid/opencode-openai.json). Desde `server/`, `pnpm exec vitest run test/integration/ingest.test.ts test/integration/valuation.test.ts` prueba la persistencia del mismo ejemplo, los canales, la deduplicación y la valoración a tarifa API con un modelo de precio conocido.

**Prueba conjunta local.** Con identidades temporales y PostgreSQL 15 en Testcontainers, el daemon Go consultó los canales de la API local y envió por HTTP las muestras de Codex y OpenCode desde su cola. La primera pasada aceptó 15 llamadas, 9 de Codex y 6 de OpenCode. La segunda con el mismo cursor no generó otro envío. Al repetir desde una base de estado vacía, la API reconoció las 15 como duplicadas. Cero rechazos. PostgreSQL conservó los desgloses anteriores y el vínculo padre-hijo. En esa prueba anterior a la activación del canal, las dos llamadas simuladas de `codex + vscode-proxy` quedaron fuera. No se enviaron muestras al servidor de Hiberus.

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
