# 12 · Telemetría de las herramientas

Cómo recoge Forge el uso de cada herramienta de IA (D211 a D215). La evidencia de cada afirmación está en `docs/research/harness-probes.md`; el plan de implementación, en `docs/phases/phase-4.md`.

## La idea

Cada herramienta publica su uso con **OpenTelemetry**, un formato estándar que sus fabricantes documentan. Forge lo recibe en el propio equipo y no abre los ficheros ni las bases de datos internas de ninguna.

```
Claude Code ─┐
opencode ────┤ OTLP/HTTP JSON            ┌──────────┐   ┌────────┐   ┌───────────┐
Codex ───────┼──► 127.0.0.1:<puerto> ──► │ receptor │─► │ diario │─► │ traductor │─► cola ─► servidor
VS Code ─────┘                           └──────────┘   └────────┘   └───────────┘
Copilot CLI ───► fichero (JSON por línea) ──────────────────▲             ▲
avisos de carpeta (hooks) ──────────────────────────────────┘   git local ┘
```

1. **Receptor**: escucha solo en el propio equipo. Filtra, escribe en el diario y entonces responde 200. No hace nada más, para atender al instante.
2. **Diario**: las señales filtradas, en ficheros de `~/forge/telemetry/`, durante 30 días (§ El diario). Permite volver a traducir si una equivalencia estaba mal.
3. **Traductor**: una tabla de equivalencias por herramienta (§ Equivalencias) que produce `UsageEvent v1`.
4. **Cola y envío**: los de `08-cli.md`, con el filtro de canales (D58).

## El diario

Lo escriben el receptor y el daemon y lo lee el traductor, todos con `cli/internal/journal`. Un fichero por **día UTC** de escritura y proceso, `AAAA-MM-DD.<proceso>.jsonl`, para que ninguno comparta fichero con otro; la poda solo toca los que se llaman así. Una línea JSON por registro:

| Campo | Qué lleva |
|---|---|
| `kind` | `call` (cuenta uso), `work` (señal de trabajo o que da carpeta), `event` (los demás que se guardan), `folder` (aviso de un hook), `session` (lo que contesta `session.get` de opencode) o `usage` (un uso ya traducido) |
| `source` | La herramienta: `claude_code`, `codex`, `copilot` (terminal y VS Code) u `opencode` |
| `origin` | Por dónde entró: `port` o `file` (el fichero de Copilot CLI). Sin él no se puede evitar el doble conteo (§ Una llamada, una sola vez). No lo llevan `session` ni `usage`, que escribe el daemon |
| `name`, `at`, `start`, `end` | Nombre con que la lista blanca reconoce el registro (`invoke_agent`, `chat`) o el del hook, nunca lo que le siga en la señal: puede ser el nombre que la persona dio a su agente. Hora en que se escribió y las que trae la señal |
| `trace`, `span`, `parent` | Ids del span |
| `res`, `attrs`, `unknown` | Recurso y atributos de la lista blanca (§ Qué se guarda), y los desconocidos: su nombre y, si es un número, su valor, como número JSON. En un aviso, `attrs` lleva `session`, `agent` y `cwd`; en una respuesta de opencode, lo que dice § Carpeta, repo y rama, con los totales en las unidades del contrato |
| `use` | Solo en `usage`: el `eventId`, la carpeta, el repo y la rama con que salió el uso, y su `parserRev` |

Un registro `usage` se escribe **antes** de guardar el uso en `state.db`: si Forge se corta entre las dos cosas, la pasada siguiente lo encuentra y el uso sale con el mismo contexto. Se apuntan también los descartados por su canal. Los de opencode llevan además sus medidas (`04-acl.md` § opencode). De un uso con varios apuntes valen **el contexto del primero**, porque el worktree puede haberse borrado y el contexto no se corrige (D114), y **las medidas del último**.

Quien vuelve a leer desde un día abre desde el fichero del día anterior y filtra por la hora de cada registro: los ficheros van por día UTC y las fechas de Forge, por el de Madrid.

## El puerto no se cierra nunca

Las herramientas reintentan poco o nada: con el puerto cerrado 15 s se pierden llamadas. Por eso el puerto no es del receptor, sino de algo que no se cae con él. Mientras el receptor vuelve, las conexiones esperan.

| Sistema | Quién tiene el puerto | Cómo lo recibe Forge |
|---|---|---|
| macOS | launchd (`Sockets`, `inetdCompatibility {Wait: true}`, `RunAtLoad`, `KeepAlive`) | Descriptor 0, con `net.FileListener` (vale sin CGO) |
| Linux y WSL con systemd | `.socket` de usuario con `TriggerLimitIntervalSec=0`, y `StartLimitIntervalSec=0` en el servicio: con los límites por defecto, un receptor que falla al arrancar cierra el puerto | Descriptor 3 |
| Windows y WSL sin systemd | Un **guardián** mínimo de Forge, que lanza el receptor y lo relanza si cae | El guardián acepta la petición, la tiene en memoria y se la entrega al receptor, reintentando hasta que la guarda |

- El guardián responde 200 cuando el receptor ha escrito; si tarda más de 1 s, responde igual y sigue intentándolo. Guarda como mucho 256 MiB pendientes (de cada petición cuentan su cuerpo y 16 KiB más); por encima contesta 503 y esas señales se pierden. Lo demás solo se pierde si lo matan a él con algo en memoria.
- El guardián no presta el puerto abierto al receptor, como hacen launchd y systemd: en Windows eso se rompe tras el primer relevo, a opencode no le llega nada y el sistema descarta las conexiones cuyo cliente ya se fue. Ejemplo y prueba en `tools/otlp-viability/rx`.
- El guardián no interpreta la petición, no guarda señales en disco (solo su log y su bloqueo) y solo se actualiza si cambia él mismo (lleva su propio número de revisión, aparte de la versión de Forge): cuanto menos haga, menos motivos tiene para caerse. Al actualizarse cierra el puerto un instante, así que lo hace al arrancar o tras 10 min sin recibir señales ni avisos de carpeta (`GET /healthz` no cuenta: el daemon lo pide en cada pasada). Con opencode abierto, que envía también en reposo, solo al arrancar.
- El guardián y el receptor hablan lo mínimo, porque pueden ser de versiones distintas: el guardián lanza `forge receiver --socket guard` y el receptor escribe en su salida una línea JSON con su dirección (un puerto libre de `127.0.0.1`) y la revisión del guardián que trae su binario; así sabe el que está en marcha si hay otro instalado. Si el guardián muere, se cierra la entrada del receptor y este sale. Si el puerto está ocupado, el guardián insiste y mira cada vez cuál dice `config.toml`.
- **El puerto atiende** si `GET /healthz` contesta con el id de este `~/forge` (`state/id`) y que puede escribir en el diario: en el mismo equipo puede haber otro Forge. El guardián lo pasa al receptor y no contesta por él (si no hay receptor, o tarda más de 1 s, da 503 sin id): aceptar la conexión no basta, porque el sistema y el guardián la aceptan aunque el receptor no arranque.
- Un receptor que falla al arrancar (versión rota, diario que no se abre) espera 1 s antes de salir, para no relanzarse en bucle. Mientras no se arregla, las conexiones esperan en la cola del sistema: en macOS caben 128, y las siguientes se pierden.
- El receptor es un proceso propio, distinto del daemon que lee git y habla con el servidor. Al actualizarse, con launchd y systemd se re-ejecuta con el puerto en la mano; con el guardián, sale y el guardián lo relanza.
- Con launchd y systemd, **el receptor tiene que volver a atender en menos de 2 s**, también al actualizarse. La cola guarda las conexiones, pero en un mensaje largo la herramienta se queda esperando su primer envío y, si se cierra entonces, no manda el último: Claude Code aguanta unos 2 s tras acabar. En launchd, `ThrottleInterval` a 1 s (por defecto son 10), aunque con `inetdCompatibility` no espera nada entre un arranque y otro: a un binario que ni siquiera arranca lo lanza unas 40 veces por segundo hasta que se arregla.
- **WSL sin systemd**: nada arranca solo. `forge setup` ofrece activar systemd, sin obligar. Si la persona no quiere, Forge arranca desde el shell, desde el hook `SessionStart` de Claude Code y desde cualquier comando `forge`, y se queda en marcha mientras la distro lo esté: sin escuchar no puede saber si hay uso.

**Lo que no se cuenta**, además de lo que Forge no mide (D212):
- El uso hecho con el puerto cerrado: en WSL sin systemd, antes de abrir el shell o sin sesión iniciada en Forge.
- El uso de una herramienta que ya estaba abierta al activar su telemetría, hasta que se reinicia (opencode no lo necesita, § Activación). Copilot CLI lee una variable de entorno, así que no basta con reiniciarlo: hay que cerrar la aplicación donde está el terminal (también VS Code), no solo la pestaña, y volver a abrirla. El aviso de Forge lo dice así.
- Lo mismo con la interfaz de Codex. Al cerrarla sigue en marcha un proceso de fondo, que solo lee la configuración al arrancar (en Windows, salvo si se abre con permisos de administrador). Forge no lo reinicia, porque podría cortar una respuesta: `forge setup`, `forge status` y `forge doctor` piden a la persona que ejecute `codex app-server daemon restart`, y la statusline y el toast remiten a `forge status`. Reiniciar el equipo también vale. `codex exec` no usa ese proceso.
- La última llamada de una herramienta matada a la fuerza antes de enviarla, y en el guardián, lo que tenga en memoria si lo matan a él o lo que pase de 256 MiB.
- Si dos distros eligieron el mismo puerto, porque una estaba parada al instalar la otra, el uso de una entra en el dispositivo de la otra hasta `forge doctor --fix`.
- Lo que Copilot CLI escriba en los microsegundos entre leer su fichero y vaciarlo (D187).
- Si a Copilot CLI lo matan a media línea y otra sesión escribe en los 5 min siguientes, la primera línea de esa sesión: queda pegada a la que está a medias, y no se entiende ninguna de las dos.
- Una llamada del agente Copilot de VS Code que el puerto perdió, aunque su copia esté en el fichero, si de esa conversación llegó otra por el puerto (§ Una llamada, una sola vez).
- Una herramienta cuya telemetría va a otro sitio, porque lo decidió la persona o la fija su empresa (§ Activación).
- Al actualizar Forge, lo que opencode gaste mientras se espera a que quede libre (§ Activación).
- opencode lanzado sin su servicio, VS Code conectado por Remote-SSH (D76) y Linux sin systemd fuera de WSL, donde Forge no activa ninguna telemetría.

## Seguridad y privacidad

- Solo `127.0.0.1`. Los envíos exigen `Content-Type: application/json` y se rechaza cualquier petición con `Origin`, para que una página web no pueda escribir, o dirigida a otro nombre que no sea el de este equipo (`Host`), para que tampoco lea; `GET /healthz` no lleva cuerpo y solo dice qué Forge es (un id al azar de su `~/forge`) y si puede escribir. Rutas: `/v1/logs`, `/v1/traces` y `/v1/folder` (los avisos de `forge hook`); `/v1/metrics` contesta 200 y descarta; el resto, 404. Cuerpos de hasta 32 MiB, también tras descomprimir (`gzip`). Lo que rechaza lo lee entero antes de contestar: si no, a quien lo envía se le corta a medias, y el guardián lo repetiría como si el receptor hubiera caído. Sin secreto compartido: el ajuste de VS Code puede viajar a otros equipos con Settings Sync y así es igual e inofensivo en todos.
- **Puerto**: 47318. Si lo tiene otro programa, o el Forge de otra cuenta del equipo, `forge setup` lo dice y no activa nada: el ajuste de VS Code viaja con Settings Sync y tiene que valer en todos los equipos. **En WSL**, el primero libre desde 47319: todas las distros comparten `127.0.0.1` y, según su red, también con Windows. Se elige una vez, al instalar el servicio (también cuando lo instala una actualización), y se guarda en `config.toml`; si más tarde está ocupado, `forge doctor --fix` elige otro y reaplica la configuración.
- **Lista blanca antes de tocar el disco** (D4): solo se guarda lo que dice § Qué se guarda. De los atributos desconocidos de un registro de uso se apunta el nombre y, si es un número, el valor; si el número llega como texto, solo cuando el nombre habla de tokens, coste o créditos. Nunca texto, y nunca sale del equipo (D104). Los que Forge conoce y no usa (el email y los ids de cuenta, el tipo de terminal…) se descartan sin apuntarlos: su lista está junto a la de cada herramienta, en `cli/internal/translate/signals`.
- **Llega más texto del que se pide.** Claude Code y Codex envían el email de la cuenta. Codex, además, el nombre del equipo y los comandos que ejecuta (`codex.tool_result`), aunque `log_user_prompt` esté apagado. Los mensajes de error (`error`, `status.message`, eventos `exception`) pueden repetir texto. Si la persona ya tenía activada la captura de contenido de una herramienta, también llegan mensajes y respuestas. De lo que llega por el puerto, nada de eso pasa del receptor.
- **El fichero de Copilot CLI lo escribe la propia herramienta, sin filtrar.** Si la persona tenía activada la captura de contenido, lleva mensajes, respuestas y comandos en claro hasta que Forge lo vacía (§ Activación). Al pasarlo al diario se aplica el mismo filtro: ese texto no entra en él ni sale del equipo.
- Nunca se activa la captura de contenido de ninguna herramienta.

### Qué se guarda

Es la lista blanca entera. De cada registro se guardan además su nombre y sus horas y, si es un span, sus ids (`trace`, `span`, `parent`). Los logs de la tabla no llevan ids: se unen por sus atributos.

| Herramienta | Registro | `kind` | Atributos |
|---|---|---|---|
| Claude Code | log `api_request` | `call` | `session.id`, `event.timestamp`, `event.sequence`, `request_id`, `request_status`, `agent_id`, `query_source` (1), `model`, `effort`, `speed`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_creation_5m_tokens`, `cache_creation_1h_tokens`, `cost_usd`, `duration_ms`, `context_window_size`, `anthropic.custom_base_url` |
| Claude Code | log `assistant_response` | `work` | `session.id`, `event.timestamp`, `event.sequence` |
| Claude Code | los demás logs | `event` | los tres de `assistant_response` |
| Codex | log `codex.sse_event` con `event.kind = response.completed` y algún atributo de tokens | `call` | `conversation.id`, `event.timestamp`, `app.version`, `originator`, `model`, `model_reasoning_effort`, `input_token_count`, `output_token_count`, `cached_token_count`, `cache_write_token_count` |
| Codex | span `run_sampling_request` | `work` | `cwd`, `turn_id` |
| Codex | spans `codex.sampling` y `codex.compaction` | `event` | `conversation.id`, `turn.id` |
| Copilot | span `chat` | `call` | `gen_ai.conversation.id`, `gen_ai.provider.name`, `server.address` (2), `gen_ai.request.model`, `gen_ai.request.reasoning.level`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.usage.cache_read.input_tokens`, `gen_ai.usage.cache_write.input_tokens`, `github.copilot.nano_aiu`, `github.copilot.initiator`, `github.copilot.request.type`, `error.type` (2), `gen_ai.response.finish_reasons` (5). Del agente Local: `gen_ai.usage.cache_creation.input_tokens`, `copilot_chat.copilot_usage_nano_aiu`, `copilot_chat.parent_chat_session_id`, `gen_ai.agent.name` (1), `copilot_chat.request.options` (3) |
| Copilot | span `invoke_agent` | `work` | `gen_ai.conversation.id`, `github.copilot.git.repository` (4), `github.copilot.git.branch` |
| opencode | span `SessionStep.attempt` | `call` | `session.id`, `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.usage.cache_read.input_tokens`, `gen_ai.usage.cache_creation.input_tokens`, `opencode.usage.cost_usd`, `error.type` (2), `effect.fiber.interrupted` |
| opencode | span `LLM.compile` | `work` | `session.id` |
| opencode | spans `SessionCompaction.compact` y `SessionCompaction.background` | `event` | `session.id` |
| opencode | span `SessionMove.move` | `event` | ninguno: no dice la sesión |
| Claude Code y Copilot | aviso de un hook (`/v1/folder`) | `folder` | sesión, subagente y carpeta (§ Carpeta, repo y rama) |

El resto se descarta, también las métricas: un mensaje de opencode son unos mil spans. Del recurso, solo `service.name`, `service.version` y `service.namespace`.

**Valores que se miran antes de guardarlos:**
1. Pueden llevar el nombre que la persona dio a su agente. De `query_source` solo se guarda `compact`, `prompt_suggestion` o `generate_session_title`, si es uno de ellos. De `gen_ai.agent.name`, solo `XtabProvider`, `summarizeConversationHistory`, `tool/runSubagent`, `searchSubagentTool` o `executionSubagentTool`, si es ese o empieza por él, y nunca lo que le siga. Si la extensión repite la petición, le pone delante `retry-`, `retry-error-` o `retry-server-error-`, que no cuenta.
2. Puede ser un servidor interno o el texto de un error: solo se guarda que estaba, con el valor `true`.
3. Es un JSON que puede llevar código: solo se guarda el nivel de esfuerzo, con ese mismo nombre de atributo.
4. Si es una URL, puede llevar credenciales: solo se guarda `host/owner/name`, con el host como llega. Si es `owner/name`, tal cual.
5. Es una lista: solo se guarda `interrupted` o, del agente Local, `cancelled`, si está.

`error.type`, `interrupted`, `cancelled` y `effect.fiber.interrupted` dicen que la llamada falló o se cortó: sin ellos, una llamada sin tokens está malformada (`04-acl.md` § ACL de harnesses).

**Cómo se reconoce cada registro.** Claude Code, por `event.name`. Codex, por `event.name` y por el nombre de sus spans: su `service.name` cambia (`codex_exec`, `codex-app-server`, `codex_cli_rs`). Todos los `codex.sse_event` se llaman igual, así que el `name` del que cuenta es, en el diario, `response.completed`; se reconoce por cualquier atributo de tokens, y no por uno fijo, para que se note si el fabricante cambia un nombre. `chat` e `invoke_agent`, por `gen_ai.operation.name`: el nombre del span lleva detrás el modelo o el agente. Los enteros llegan unas veces como número y otras como texto, y valen igual. La hora de un log es su `event.timestamp`: Codex manda `timeUnixNano` a cero.

## Activación (D211)

La hace `forge setup` y también la actualización del CLI, con el puerto ya atendiendo. Guarda copia, cambia lo mínimo, lo cuenta a la persona y `forge uninstall` lo deshace. Una herramienta que falla no frena a las demás: el daemon la repite en una hora. **Si la persona ya envía su telemetría a otro sitio, no se toca** y se avisa de que esa herramienta no se contará. Lo mismo si la fija la empresa: su política gana a los ajustes de la persona (probado en Claude Code, Codex y Copilot CLI). Forge la ve si está en su fichero: `managed-settings.json` y `managed-settings.d/` de Claude Code, `managed-settings.json` de Copilot (también para VS Code) y `managed_config.toml` de Codex, y solo cuenta si apaga la telemetría o la envía a otro sitio. Lo que puso el propio Forge, de esta versión o de otra, no es otro destino: se sustituye o se borra, esté donde esté (también en el entorno de VS Code en Remote-WSL).

**Qué es de Forge** lo dice el destino, justo como lo escribe: `http://127.0.0.1` con un puerto de Forge, o un fichero suyo de `~/forge/telemetry`. Con otro destino, las demás claves también son de la persona, aunque se parezcan a las de Forge. Si el destino ajeno llega después, Forge retira lo suyo. En Claude Code también lo es un exportador que la persona ponga después (`OTEL_METRICS_EXPORTER=prometheus`): Forge se retira, pero deja encendida la telemetría que ese exportador necesita. Una telemetría encendida sin decir adónde también es otro destino: envía al puerto por defecto del equipo.

Un `OTEL_EXPORTER_OTLP_ENDPOINT` ajeno en el entorno de la persona es otro destino para **Copilot CLI**, que con él ya exporta allí (con la variable de Forge además, solo escribiría en el fichero), y para **opencode**, cuyo servicio lo hereda. En **Claude Code** solo lo es si su telemetría ya está activada: sin `CLAUDE_CODE_ENABLE_TELEMETRY` no envía nada. En **VS Code** también lo es, para sus cuatro agentes: gana a los ajustes que pone Forge. Un `COPILOT_OTEL_ENDPOINT` ajeno, solo para su agente Local, que puede ir a otro sitio él solo; si son los demás los que van a otro sitio, Forge no toca ninguno.

| Herramienta | Dónde | Qué |
|---|---|---|
| Claude Code | `~/.claude/settings.json` (o `$CLAUDE_CONFIG_DIR`) → `env` | `CLAUDE_CODE_ENABLE_TELEMETRY=1`, `OTEL_LOGS_EXPORTER=otlp`, `OTEL_METRICS_EXPORTER=none`, `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`, `OTEL_EXPORTER_OTLP_ENDPOINT`. Si la persona tiene las propias de los logs (`OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`, `OTEL_EXPORTER_OTLP_LOGS_PROTOCOL`), también esas, porque ganan a las generales |
| Copilot CLI | Variable de entorno del usuario | `COPILOT_OTEL_FILE_EXPORTER_PATH`, hacia `~/forge/telemetry/copilot-cli.jsonl` (su `settings.json` no tiene efecto). El bloque del shell no la pone si al arrancar ya hay otro destino: una ruta o un `OTEL_EXPORTER_OTLP_ENDPOINT`, un `COPILOT_OTEL_EXPORTER_TYPE` distinto de `file` o `COPILOT_OTEL_ENABLED=true`. macOS: un LaunchAgent que hace `launchctl setenv` al iniciar sesión; Windows: `HKCU\Environment`; Linux y WSL: un bloque marcado en los ficheros de arranque del shell (`08-cli.md` § Servicio sin administrador). |
| opencode | `opencode service set env`, solo si `opencode service get env` da otro valor y no hay ninguna sesión en `session.active` | `OTEL_EXPORTER_OTLP_ENDPOINT` |
| Codex | `~/.codex/config.toml` → `[otel]` | `exporter` y `trace_exporter` (`otlp-http`, `protocol = "json"`), `metrics_exporter = "none"`, `log_user_prompt = false`, `tool_result = { max_bytes = 0 }` (la salida de los comandos no llega; los comandos sí, y los quita la lista blanca) |
| VS Code | Ajustes de usuario; con Remote-WSL, además, los de máquina de la distro (`~/.vscode-server/data/Machine/settings.json`), con el puerto de la distro (se comprueba en P4.2d) | `chat.agentHost.otel.{enabled, exporterType: "otlp-http", otlpEndpoint}`: envía en JSON por defecto y no admite que la persona fije el protocolo. Para el agente Local, que VS Code retira en febrero de 2027, `github.copilot.chat.otel.{enabled, exporterType: "otlp-http", otlpEndpoint}` en los de usuario |

El daemon no ve las variables del shell: si una cambia la carpeta de una herramienta, `forge setup` guarda esa carpeta en `settings` y el daemon usa esa; hasta que se ejecute, la de por defecto. Guarda también dónde está el binario de opencode. Los programas se buscan además en las carpetas de los instaladores (`04-acl.md` § opencode). Para saber si la persona tiene otro destino, busca los nombres de las variables de OpenTelemetry y de Copilot en los ficheros de arranque del shell, en `HKCU\Environment` y con `launchctl getenv`, sin ejecutar nada; no guarda ni registra el valor, solo si es ajeno. `forge setup` mira además su propio entorno: una variable puesta por otra vía no se ve hasta ejecutarlo.

**Lo que no se entiende no se toca**: un fichero roto, una clave con un valor de otro tipo o un `[otel]` de Codex en una línea o con claves punteadas. Tampoco un `settings.json` de Claude Code con comentarios o comas finales, porque Claude Code lo ignora entero. `forge setup`, `forge doctor` y `forge doctor --fix` dicen a la persona en qué fichero, qué tiene que corregir y, si falta algo de Forge, qué escribir en él.

**opencode**: `set env` y `unset env` paran su servicio aunque el valor no cambie, y cortan la respuesta en curso. Por eso Forge mira antes si hace falta y, si está respondiendo, lo deja para otra pasada del daemon: hasta entonces ese uso no llega. Una ventana abierta lo vuelve a arrancar sola, ya con la telemetría. `forge uninstall` avisa si está respondiendo y pide confirmar; con `--yes`, sigue.

**Copilot CLI va por fichero** porque así no ocupa la variable estándar `OTEL_EXPORTER_OTLP_ENDPOINT`, que afectaría a otros programas. Forge lo pasa al diario por posición y lo vacía cuando lo ha leído entero y lleva 5 min sin nada nuevo, también con la sesión abierta (D187). Las métricas no cuentan como nuevo: se escriben solas mientras Copilot CLI (cada minuto) o VS Code (cada 10 s) están abiertos, y con ellas el fichero no se vaciaría nunca. Los 5 min van por el reloj de Forge, no por la fecha del fichero. Junto a la posición guarda un resumen (sha256) de lo que tiene justo delante: si no coincide, el fichero es otro o lo han vaciado, y se lee desde el principio, porque repetir no duplica. Una línea a medias se deja para la pasada siguiente y, si en esos 5 min nadie la acaba, se vacía con lo demás. Una que no se entiende se salta. El log dice solo cuántas.

Remote-SSH queda fuera, y `forge setup` lo dice; Remote-WSL se comprueba con cuenta real en P4.2d (D76). Allí el agente Local no lee sus ajustes de los de máquina de la distro: su uso llega por el fichero de Copilot CLI, si hereda la variable.

## Carpeta, repo y rama

La imputación necesita la carpeta. El repo y la rama salen de git en local (`04-acl.md` § Carpeta, repo y rama).

| Herramienta | De dónde sale la carpeta |
|---|---|
| Claude Code | Hooks `SessionStart` y `CwdChanged`; `SubagentStart` para un subagente en su propio worktree |
| Copilot CLI y agente Copilot de VS Code | Hook `agentStop` (y `sessionEnd` de reserva) en `~/.copilot/hooks/` |
| VS Code, agente Local | El mismo hook, si llega: según su código, VS Code lo lanza también en este agente, con `session_id` y `cwd`, si tiene los hooks activos (`chat.useHooks`). Si no llega, no hay carpeta: repo y rama, de `github.copilot.git.repository` y `github.copilot.git.branch` en su span `invoke_agent` (los dos caminos se comprueban en P4.2d). Vale el que contiene la hora de la llamada y tiene su conversación o su traza: al compactar, la llamada puede llevar otra conversación. Si el repo es una URL se convierte como la de `origin` (`04-acl.md` § Carpeta, repo y rama), y el alias SSH del host se resuelve aunque llegue como `https`, porque la extensión convierte así las URL SSH (D66): lo hace el traductor, no el receptor. Si es `owner/name`, se antepone `github.com/` |
| opencode | `session.get` de su servicio: la primera llamada de una sesión sale en la pasada siguiente, y las demás no preguntan. Una sesión se puede mover a otra carpeta (`/worktrees`, o el propio agente), y el span `SessionMove.move` lo dice, pero no de cuál es: tras él se vuelve a preguntar por cada sesión, una vez, cuando tenga una llamada nueva. Con una respuesta en marcha, la sesión se mueve al acabar ese paso: la llamada del paso conserva la carpeta con que empezó. Si no se puede preguntar en 24 h, sale con la carpeta anterior. Si se mueve antes de la primera pregunta, lo de antes sale con la nueva: opencode solo dice la de ahora. La respuesta (carpeta, hora de creación, modelo con su proveedor y su esfuerzo, sesión padre y totales, sin texto) se apunta en el diario |
| Codex | Atributo `cwd` del span `run_sampling_request`. Ese span no lleva la conversación: la da el span `codex.sampling` o `codex.compaction` cuyo `turn.id` es igual a su `turn_id`. No vale unirlos por la traza: un subagente comparte la de quien lo lanza. La llamada llega en un log sin traza y se une por `conversation.id` y hora: toma la carpeta del `run_sampling_request` que contiene su `event.timestamp`. Si lo que la contiene es un `codex.compaction`, la del `run_sampling_request` anterior más cercano de esa conversación |

**Hooks prohibidos**, porque reciben texto: `UserPromptSubmit` de Claude Code y, de Copilot, `sessionStart` (`initialPrompt`), `subagentStop` (`response`) y `preCompact` (`customInstructions`). De los demás, `forge hook` se queda con la sesión, el subagente y la carpeta, les pone la hora en que saltó y se lo manda al receptor por el puerto. Es un comando y no un hook de tipo `http`, porque `SessionStart` de Claude Code no llega por HTTP. En Claude Code va sin shell, con el binario en `command` y lo demás en `args`: en un Windows sin Git Bash, el shell sería PowerShell, que lee la orden de otra manera. Copilot sí lo lanza con un shell: `bash` en macOS y Linux y PowerShell en Windows, y Forge da la orden de cada uno. El nombre del hook va en el comando: Copilot no lo dice en lo que envía.

| Dato | Claude Code | Copilot |
|---|---|---|
| Sesión | `session_id` | `sessionId` (`session_id` en el agente Local de VS Code). Si trae `parentAgentId`, es el aviso de un subagente y la sesión es esa: su `sessionId` no sale en ninguna señal y parecería una sesión sin telemetría. Si a quien lo lanzó también lo lanzó otro subagente, `parentAgentId` tampoco es una sesión: se nota en que `transcriptPath`, que es la ruta de la sesión, no lo nombra. Ese aviso no se manda, porque el de quien los lanzó llega después |
| Subagente | `agent_id` | — (ninguna señal lo lleva) |
| Carpeta | `cwd` | `cwd` |

En Claude Code vale el último aviso anterior a la llamada: el de su subagente si lo hay y, si no, el de la sesión. Si solo hay avisos posteriores, el primero.

**El aviso puede llegar después que la llamada** (`agentStop` salta al acabar la respuesta) y el contexto de un uso no se corrige (D114): el traductor no encola una llamada sin carpeta hasta que llega el aviso de su sesión o pasan 24 h desde que Forge la leyó. En Copilot, el aviso es el primero posterior a la llamada. En Codex, el span que la contiene, que no sale hasta que acaban las herramientas de esa llamada: pueden ser minutos. Pasadas las 24 h vale el aviso anterior de esa sesión (`copilot -p "/compact"` no lanza ninguno) y, si tampoco hay, la llamada sale sin carpeta. Las que esperan están en `waiting_calls` de `state.db`, que se escribe en la misma transacción que el cursor. Una llamada del agente Local espera a lo primero que llegue: el aviso, con la carpeta, o su span `invoke_agent`, que sale también al acabar la respuesta y trae solo el repo y la rama. Si están los dos, vale el aviso. Ese span no vale para las llamadas de los demás agentes, que siempre avisan.

## Equivalencias

| Dato | Claude Code | Copilot CLI y agente Copilot de VS Code | Agente Local de VS Code | opencode | Codex |
|---|---|---|---|---|---|
| Herramienta (`tool.kind`) | `claude_code`, también en VS Code y en Claude Desktop (`service.name = claude-code-desktop`) | CLI: `copilot_cli`; VS Code: `copilot_vscode` | `copilot_vscode` | `opencode` | `codex`, también en VS Code |
| Señal de trabajo: llamó al modelo (D104) | `event.name = assistant_response` (solo sale si la respuesta trae texto: no hay una por llamada) | span con `gen_ai.operation.name = invoke_agent` | igual que Copilot | span `LLM.compile` | span `run_sampling_request` |
| Terminal o VS Code | `service.namespace = vscode.agent-host` en VS Code | igual | siempre VS Code; `service.name = copilot-chat` | — | `service.namespace`, igual, u `originator` (se comprueba en P4.2d) |
| Registro que cuenta | `event.name = api_request` | span con `gen_ai.operation.name = chat` | igual; no los de `XtabProvider` (sugerencias de edición, a coste 0) | span `SessionStep.attempt` | `event.kind = response.completed` con algún atributo de tokens (llega otro igual sin ninguno, que no cuenta) |
| Clave (`eventId`) | sesión + `request_id` | `traceId` + `spanId` | igual | `traceId` + `spanId`; la compactación, los del span que es padre de su `LLM.compile` | conversación + `event.timestamp` + `input_token_count` + `output_token_count`, tal como llegan (no da id propio) |
| Hora (`occurredAt`) | `event.timestamp` | el fin del span | igual | el fin del span, que incluye las herramientas de esa llamada | `event.timestamp` |
| Versión de la herramienta | `service.version` | `service.version` | igual | `service.version` | `app.version` |
| Modelo | `model` | `gen_ai.request.model` | igual | `gen_ai.request.model` | `model` |
| Proveedor (`provider.raw`, D58) | terminal y Claude Desktop: `anthropic`; en VS Code, `anthropic` o `github-copilot` según el modelo (`04-acl.md` § Quién paga en VS Code) | `github-copilot`, o el de la clave de la persona (`04-acl.md` § Copilot) | igual | `gen_ai.provider.name` | terminal: `openai`; en VS Code, `github-copilot` |
| Entrada | `input_tokens` (sin caché) | `gen_ai.usage.input_tokens` (**con** caché, leída y escrita) | igual | `gen_ai.usage.input_tokens` (**con** caché, igual) | `input_token_count` (**con** caché, igual) |
| Salida (con el razonamiento dentro; `reasoning = 0`, D111) | `output_tokens` | `gen_ai.usage.output_tokens` | igual | `gen_ai.usage.output_tokens` | `output_token_count` |
| Lectura de caché | `cache_read_tokens` | `gen_ai.usage.cache_read.input_tokens` | igual | `gen_ai.usage.cache_read.input_tokens` | `cached_token_count` |
| Escritura de caché | `cache_creation_5m_tokens`, `cache_creation_1h_tokens` | `gen_ai.usage.cache_write.input_tokens`, como de 5 min (no distingue) | `gen_ai.usage.cache_creation.input_tokens`, como de 5 min (no distingue) | `gen_ai.usage.cache_creation.input_tokens`, como de 5 min (no distingue) | `cache_write_token_count`, como de 5 min (no distingue) |
| Velocidad (*fast mode*, D57) | `speed` (`normal` es `standard` en el contrato) | — | — | — | — |
| Duración | `duration_ms` | la del span | igual | la del span, con las herramientas de esa llamada | — |
| Coste informado | `cost_usd` (no se usa: se valora con D81) | `github.copilot.nano_aiu` (créditos = nano / 1e9) | `copilot_chat.copilot_usage_nano_aiu` (igual) | `opencode.usage.cost_usd` | — |
| Sesión | `session.id` | `gen_ai.conversation.id` | igual | `session.id` | `conversation.id` |
| Esfuerzo | `effort` | `gen_ai.request.reasoning.level` | `reasoning.effort`, `output_config.effort` o `reasoning_effort`, según el modelo, dentro de `copilot_chat.request.options` | el de la sesión (`session.get`), si la llamada es de su modelo | `model_reasoning_effort` |
| Subagente | `agent_id` | `github.copilot.initiator = sub-agent` | `gen_ai.agent.name` empieza por `tool/runSubagent`, `searchSubagentTool` o `executionSubagentTool`; su sesión padre, si la trae, `copilot_chat.parent_chat_session_id` | sesión con `parentID` | — |
| Compactación | `query_source = compact` | `github.copilot.request.type = compaction` | `gen_ai.agent.name` empieza por `summarizeConversationHistory` | span `SessionCompaction.compact` o `SessionCompaction.background` que es padre de un `LLM.compile`; su uso, total de la sesión menos lo ya contado (`04-acl.md` § opencode) | sus llamadas cuentan, sin marcarlas (D212) |
| Tokens estimados (`estimated`) | con `request_status`: llamada cortada a mitad | — | — | — | — |
| Límite de contexto | `context_window_size` | models.dev | igual | models.dev | models.dev |

Donde la entrada incluye la caché, el traductor resta la lectura y la escritura: en el contrato son disjuntas. Los nombres del agente Local salen de su código y se confirman con cuenta real en P4.2d.

## Una llamada, una sola vez (D60)

- Reenvíos de la misma señal: misma clave, no se duplica. El contador de descartados por canal (D58), que es orientativo, sí suma otra vez si el reenvío se lee en otra pasada.
- **VS Code con Copilot**: hereda la variable de Copilot CLI, y con ella su extensión (`service.name = copilot-chat`) escribe en el fichero. Es una copia si la llamada es del agente Copilot, que ya la envía por el puerto (`service.name = github-copilot`), y la única señal si es del agente Local. Se cuenta solo si el puerto no cuenta ya esa conversación (`gen_ai.conversation.id`) como del agente Copilot: el Local envía a un solo sitio, así que lo suyo no es copia de nada. Se mira al ir a encolarla, ya con su carpeta y nunca antes de una pasada, por si la otra llega después. Si es el mismo span por los dos caminos, comparten clave y es una sola llamada.
- **opencode**: una llamada cuyo span llega después de restar una compactación, o de fijar la línea base, no sale: su gasto ya va ahí (`04-acl.md` § opencode).
- `service.namespace = vscode.agent-host` distingue VS Code de la terminal.
- **Claude y Codex dentro de VS Code**: envían a un solo destino por sesión, según su código. Sin comprobar con cuenta real; es condición de P4.2d. Quién los paga, en `04-acl.md` § Quién paga en VS Code.

## Cuando no llega algo (D104)

| Estado | Cuándo | Qué se hace |
|---|---|---|
| **No llega telemetría** | A una herramienta detectada le falta la configuración de Forge, o ha cambiado; el puerto no atiende en dos pasadas seguidas del daemon (todas menos Copilot CLI, cuyo uso va por fichero; su carpeta sí llega por el puerto, y pasadas 24 h sus usos salen con la del aviso anterior o sin ella); o tres sesiones seguidas avisadas por un hook siguen sin ninguna señal una hora después (una sola puede ser abrir y cerrar sin escribir). Un aviso de Copilot no dice de cuál es: sin señales, cuenta para Copilot CLI si está instalado y, si no, para VS Code | Aviso a la persona y en Salud. `doctor --fix` repara la configuración y el servicio. Si están bien y las sesiones siguen sin señales, falta reiniciar la herramienta (con Copilot CLI, la aplicación del terminal) o su empresa fija la telemetría sin que Forge lo vea; el aviso pide primero reiniciar. Si la telemetría va a otro sitio porque la persona o su empresa lo decidió, no se toca: se dice que ese uso no se cuenta |
| **Faltan llamadas** | Pasan 24 h entre dos señales de trabajo de la herramienta (§ Equivalencias) sin ninguna llamada con tokens entre medias ni en la hora siguiente a la segunda (la señal de opencode sale antes que la respuesta), o hay huecos en `event.sequence` de Claude Code. Ese número es del proceso y cuenta todos sus eventos: si baja, es otro proceso y no un hueco; y no falta el que llegó con otra sesión, porque `/clear` abre una y sigue la cuenta. Un número se da por perdido a los 5 min, por si su envío llega después que el siguiente | Aviso a la persona y en Salud. Sin tokens: revisar la tabla de equivalencias. Con huecos: señales que no llegaron; revisar el puerto y el servicio. Un hueco no se rellena: el estado vuelve a `ok` tras 24 h con llamadas y sin huecos nuevos |

**Motivos** (lista cerrada; el heartbeat y `tool_state` llevan el código, y el texto sale de `11-insights.md` § 7). De «No llega telemetría»: `config_missing` (falta o ha cambiado, sin otro destino), `port_closed` (el puerto no atiende), `other_destination` (la persona la envía a otro sitio), `managed` (la fija su empresa) y `sessions_without_signals`. De «Faltan llamadas»: `no_tokens` y `sequence_gaps`. `other_destination` y `managed` no cuentan como problema: se ven en Ajustes, Salud y `forge doctor`, y no salen como problema en `forge status`, la statusline, el toast, los contadores ni el checklist de cierre. Mientras se espera a que opencode quede libre (`12-telemetry.md` § Activación), su estado es `ok` y `forge doctor` dice que falta activarlo. Fuera de la actualización el daemon no repara nada solo: una herramienta instalada después sale como `config_missing`. Si se cumplen varios, vale el primero de esta lista: `managed`, `other_destination`, `port_closed`, `config_missing`, `sessions_without_signals`, `no_tokens`, `sequence_gaps`.

**Lo que Forge no puede saber.** Codex y opencode no avisan de sus sesiones. Si su configuración está bien y no envían nada, no salta ningún estado. El agente Local de VS Code sí avisa, según su código, y sus sesiones cuentan como las de Copilot; con los hooks desactivados en VS Code, no. Tampoco se ve `opencode run` con el servicio de opencode parado: va por su cuenta, sin leer la configuración del servicio, y su uso no llega. Por eso Ajustes enseña cuándo fue el último uso de cada herramienta, y no dice que esté recibiendo.

**Qué se recupera.** Con la tabla corregida, `forge resync` vuelve a traducir el **diario** (30 días) con un `parserRev` mayor (D56): sirve cuando el dato estaba guardado y se entendió mal. No se recupera lo que no está en el diario: una señal que no llegó, un registro que el fabricante renombró o un texto en un atributo que la tabla no conocía. Un número renombrado sí: su valor está en el diario (§ Seguridad y privacidad).
