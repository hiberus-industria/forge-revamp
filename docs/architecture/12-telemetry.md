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
2. **Diario**: ficheros en `~/forge/telemetry/`, uno por día y por proceso que escribe (receptor y daemon), 30 días. Así ninguno comparte fichero con otro. Guarda las señales filtradas, los avisos de carpeta, lo que se pregunta a opencode y, de cada uso, la carpeta, el repo y la rama con que salió; de los de opencode, incluidos los descartados por su canal, también sus medidas y su `parserRev` (`04-acl.md` § opencode). Permite volver a traducir si una equivalencia estaba mal: el uso conserva esa carpeta, ese repo y esa rama, porque el worktree puede haberse borrado y el contexto de un uso no se corrige (D114).
3. **Traductor**: una tabla de equivalencias por herramienta (§ Equivalencias) que produce `UsageEvent v1`.
4. **Cola y envío**: los de `08-cli.md`, con el filtro de canales (D58).

## El puerto no se cierra nunca

Las herramientas reintentan poco o nada: con el puerto cerrado 15 s se pierden llamadas. Por eso el puerto no es del receptor, sino de algo que no se cae con él. Mientras el receptor vuelve, las conexiones esperan.

| Sistema | Quién tiene el puerto | Cómo lo recibe Forge |
|---|---|---|
| macOS | launchd (`Sockets`, `inetdCompatibility {Wait: true}`, `RunAtLoad`, `KeepAlive`) | Descriptor 0, con `net.FileListener` (vale sin CGO) |
| Linux y WSL con systemd | `.socket` de usuario con `TriggerLimitIntervalSec=0`, y `StartLimitIntervalSec=0` en el servicio: con los límites por defecto, un receptor que falla al arrancar cierra el puerto | Descriptor 3 |
| Windows y WSL sin systemd | Un **guardián** mínimo de Forge, que lanza el receptor y lo relanza si cae | El guardián acepta la petición, la tiene en memoria y se la entrega al receptor, reintentando hasta que la guarda |

- El guardián responde 200 cuando el receptor ha escrito; si tarda más de 1 s, responde igual y sigue intentándolo. Lo único que se puede perder es lo que tenga en memoria si lo matan a él.
- El guardián no presta el puerto abierto al receptor, como hacen launchd y systemd: en Windows eso se rompe tras el primer relevo, a opencode no le llega nada y el sistema descarta las conexiones cuyo cliente ya se fue. Ejemplo y prueba en `tools/otlp-viability/rx`.
- El guardián no interpreta la petición, no guarda señales en disco (solo su log y su bloqueo) y solo se actualiza si cambia él mismo (lleva su propio número de revisión, aparte de la versión de Forge): cuanto menos haga, menos motivos tiene para caerse. Al actualizarse cierra el puerto un instante, así que lo hace al arrancar o tras 10 min sin recibir señales ni avisos de carpeta (`GET /healthz` no cuenta: el daemon lo pide en cada pasada). Con opencode abierto, que envía también en reposo, solo al arrancar.
- **El puerto atiende** si `GET /healthz` contesta con el id de este `~/forge` y que puede escribir en el diario: en el mismo equipo puede haber otro Forge. El guardián lo pasa al receptor y no contesta por él: aceptar la conexión no basta, porque el sistema y el guardián la aceptan aunque el receptor no arranque.
- Un receptor que falla al arrancar (versión rota, diario que no se abre) espera 1 s antes de salir, para no relanzarse en bucle.
- El receptor es un proceso propio, distinto del daemon que lee git y habla con el servidor.
- Con launchd y systemd, **el receptor tiene que volver a atender en menos de 2 s**, también al actualizarse. La cola guarda las conexiones, pero en un mensaje largo la herramienta se queda esperando su primer envío y, si se cierra entonces, no manda el último: Claude Code aguanta unos 2 s tras acabar. En launchd, `ThrottleInterval` a 1 s (por defecto son 10).
- **WSL sin systemd**: nada arranca solo. `forge setup` ofrece activar systemd, sin obligar. Si la persona no quiere, Forge arranca desde el shell y desde el hook `SessionStart` de Claude Code, y se queda en marcha mientras la distro lo esté: sin escuchar no puede saber si hay uso.

**Lo que no se cuenta**, además de lo que Forge no mide (D212):
- El uso hecho con el puerto cerrado: en WSL sin systemd, antes de abrir el shell o sin sesión iniciada en Forge.
- El uso de una herramienta que ya estaba abierta al activar su telemetría, hasta que se reinicia (opencode no lo necesita, § Activación). Copilot CLI lee una variable de entorno, así que no basta con reiniciarlo: hay que cerrar la aplicación donde está el terminal (también VS Code), no solo la pestaña, y volver a abrirla. El aviso de Forge lo dice así.
- La última llamada de una herramienta matada a la fuerza antes de enviarla, y lo que tenga en memoria el guardián si lo matan a él.
- Lo que Copilot CLI escriba en los microsegundos entre leer su fichero y vaciarlo (D187).
- Una herramienta cuya telemetría va a otro sitio, porque lo decidió la persona o la fija su empresa (§ Activación).
- opencode lanzado sin su servicio, y VS Code conectado por Remote-SSH (D76).

## Seguridad y privacidad

- Solo `127.0.0.1`. Los envíos exigen `Content-Type: application/json` y se rechaza cualquier petición con `Origin`, para que una página web no pueda escribir; `GET /healthz` no lleva cuerpo y solo dice qué Forge es (un id al azar de su `~/forge`) y si puede escribir. Sin secreto compartido: el ajuste de VS Code puede viajar a otros equipos con Settings Sync y así es igual e inofensivo en todos.
- **Puerto**: 47318. Si lo tiene otro programa, o el Forge de otra cuenta del equipo, `forge setup` lo dice y no activa nada: el ajuste de VS Code viaja con Settings Sync y tiene que valer en todos los equipos. **En WSL**, el primero libre desde 47319: todas las distros comparten `127.0.0.1` y, según su red, también con Windows. Se elige una vez, al instalar el servicio (también cuando lo instala una actualización), y se guarda en `config.toml`; si más tarde está ocupado, `forge doctor --fix` elige otro y reaplica la configuración.
- **Lista blanca antes de tocar el disco** (D4): solo se guardan los atributos que nombra este documento. De los atributos desconocidos de un registro de uso se apunta el nombre y, si es un número, el valor; si el número llega como texto, solo cuando el nombre habla de tokens, coste o créditos. Nunca texto, y nunca sale del equipo (D104). De los registros que no cuentan uso solo se guardan, con su nombre, sesión y hora: la señal de trabajo de cada herramienta (§ Equivalencias), con la carpeta, el repo o la rama que traiga (§ Carpeta, repo y rama); en Claude Code, todos, con su `event.sequence`; y en opencode, `SessionCompaction.compact`, con el id y el padre del span, también en `LLM.compile`. El resto se descarta: un mensaje de opencode son unos mil spans. Claude Code y Codex envían el email de la cuenta: se descarta aquí. El fichero de Copilot CLI lo escribe la propia herramienta, sin captura de contenido: el mismo filtro se aplica al pasarlo al diario.
- Nunca se activa la captura de contenido de ninguna herramienta.

## Activación (D211)

La hace `forge setup` y también la actualización del CLI. Guarda copia, cambia lo mínimo, lo cuenta a la persona y `forge uninstall` lo deshace. **Si la persona ya envía su telemetría a otro sitio, no se toca** y se avisa de que esa herramienta no se contará. Lo mismo si la fija la empresa: su política gana a los ajustes de la persona (probado en Copilot CLI). Lo que puso el propio Forge, de esta versión o de otra, no es otro destino: se sustituye o se borra, esté donde esté (también en el entorno de VS Code en Remote-WSL).

| Herramienta | Dónde | Qué |
|---|---|---|
| Claude Code | `~/.claude/settings.json` (o `$CLAUDE_CONFIG_DIR`) → `env` | `CLAUDE_CODE_ENABLE_TELEMETRY=1`, `OTEL_LOGS_EXPORTER=otlp`, `OTEL_METRICS_EXPORTER=none`, `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`, `OTEL_EXPORTER_OTLP_ENDPOINT` |
| Copilot CLI | Variable de entorno del usuario | `COPILOT_OTEL_FILE_EXPORTER_PATH` (su `settings.json` no tiene efecto). macOS: un LaunchAgent que hace `launchctl setenv` al iniciar sesión; Windows: `HKCU\Environment`; Linux y WSL: un bloque marcado en `~/.profile` y en el fichero de inicio del shell. Que sobreviva a un reinicio se comprueba en P4.3 (D215) |
| opencode | `opencode service set env`, solo si `opencode service get env` da otro valor y no hay ninguna sesión en `session.active` | `OTEL_EXPORTER_OTLP_ENDPOINT` |
| Codex | `~/.codex/config.toml` → `[otel]` | `exporter` y `trace_exporter` (`otlp-http`, `protocol = "json"`), `metrics_exporter = "none"`, `log_user_prompt = false` |
| VS Code | Ajustes de usuario; con Remote-WSL, los de máquina de la distro (`~/.vscode-server/data/Machine/settings.json`), con el puerto de la distro (se comprueba en P4.2b) | `chat.agentHost.otel.{enabled, exporterType: "otlp-http", otlpProtocol: "http/json", otlpEndpoint}`. Para el agente Local, que VS Code retira en febrero de 2027, `github.copilot.chat.otel.*` |

El daemon no ve las variables del shell: si una cambia la carpeta de una herramienta, `forge setup` guarda esa carpeta en `settings` y el daemon usa esa; hasta que se ejecute, la de por defecto.

**opencode**: `set env` y `unset env` paran su servicio aunque el valor no cambie, y cortan la respuesta en curso. Por eso Forge mira antes si hace falta y, si está respondiendo, lo deja para otra pasada del daemon. Una ventana abierta lo vuelve a arrancar sola, ya con la telemetría. `forge uninstall` avisa si está respondiendo y pide confirmar; con `--yes`, sigue.

**Copilot CLI va por fichero** porque así no ocupa la variable estándar `OTEL_EXPORTER_OTLP_ENDPOINT`, que afectaría a otros programas. Forge lo pasa al diario por posición y lo vacía cuando lo ha leído entero, también con la sesión abierta (D187).

Remote-SSH queda fuera, y `forge setup` lo dice; Remote-WSL se comprueba con cuenta real en P4.2b (D76).

## Carpeta, repo y rama

La imputación necesita la carpeta. El repo y la rama salen de git en local (`04-acl.md` § Carpeta, repo y rama).

| Herramienta | De dónde sale la carpeta |
|---|---|
| Claude Code | Hooks `SessionStart` y `CwdChanged`; `SubagentStart` para un subagente en su propio worktree |
| Copilot CLI y agente Copilot de VS Code | Hook `agentStop` (y `sessionEnd` de reserva) en `~/.copilot/hooks/` |
| VS Code, agente Local | No da carpeta: repo y rama, de `github.copilot.git.repository` (`owner/name`: se antepone `github.com/`) y `github.copilot.git.branch` en su span `invoke_agent` (se comprueba en P4.2b) |
| opencode | `session.get` de su servicio. La respuesta (carpeta, hora de creación, esfuerzo, sesión padre y totales, sin texto) se apunta en el diario |
| Codex | Atributo `cwd` del span `run_sampling_request`. El resto de sus trazas se descarta |

**Hooks prohibidos**, porque reciben el texto de la persona: `UserPromptSubmit` de Claude Code y `sessionStart` de Copilot (`initialPrompt`). De los demás, `forge hook` se queda con la sesión, el subagente (`agent_id`) y la carpeta, les pone la hora en que saltó y se lo manda al receptor por el puerto. Es un comando y no un hook de tipo `http`, porque `SessionStart` de Claude Code no llega por HTTP.

**El aviso puede llegar después que la llamada** (`agentStop` salta al acabar la respuesta) y el contexto de un uso no se corrige (D114): el traductor no encola una llamada sin carpeta hasta que llega el aviso de su sesión (en Copilot, el primero posterior a la llamada) o pasan 24 h. Entonces sale sin carpeta. Las que esperan están en `waiting_calls` de `state.db`, que se escribe en la misma transacción que el cursor. El agente Local no tiene aviso, pero espera igual a su span `invoke_agent`, que llega al acabar la respuesta y trae el repo y la rama.

## Equivalencias

| Dato | Claude Code | Copilot (CLI y VS Code) | opencode | Codex |
|---|---|---|---|---|
| Herramienta (`tool.kind`) | `claude_code`, también en VS Code | CLI: `copilot_cli`; agentes Copilot y Local de VS Code: `copilot_vscode` | `opencode` | `codex`, también en VS Code |
| Señal de trabajo: llamó al modelo (D104) | `event.name = assistant_response` | span `invoke_agent` | span `LLM.compile` | span `run_sampling_request` |
| Registro que cuenta | `event.name = api_request` | span `chat …` | span `SessionStep.attempt` | `event.kind = response.completed` con `output_token_count` |
| Clave (`eventId`) | sesión + `request_id` | `traceId` + `spanId` | `traceId` + `spanId`; la compactación, los de su span `SessionCompaction.compact` | conversación + `event.timestamp` + `input_token_count` + `output_token_count`, tal como llegan (no da id propio) |
| Hora (`occurredAt`) | `event.timestamp` | el fin del span | el fin del span | `event.timestamp` |
| Versión de la herramienta | `service.version` | `service.version` | `service.version` | `app.version` |
| Modelo | `model` | `gen_ai.request.model` | `gen_ai.request.model` | `model` |
| Proveedor (`provider.raw`, D58) | terminal: `anthropic`; en VS Code, `anthropic` o `github-copilot` según el modelo (`04-acl.md` § Quién paga en VS Code) | `github-copilot` | `gen_ai.provider.name` | terminal: `openai`; en VS Code, `github-copilot` |
| Entrada | `input_tokens` (sin caché) | `gen_ai.usage.input_tokens` (**con** caché) | igual que Copilot | `input_token_count` (**con** caché) |
| Salida (con el razonamiento dentro; `reasoning = 0`, D111) | `output_tokens` | `gen_ai.usage.output_tokens` | igual | `output_token_count` |
| Lectura de caché | `cache_read_tokens` | `gen_ai.usage.cache_read.input_tokens` | igual | `cached_token_count` |
| Escritura de caché | `cache_creation_5m_tokens`, `cache_creation_1h_tokens` | `gen_ai.usage.cache_write.input_tokens`, como de 5 min (no distingue) | `gen_ai.usage.cache_creation.input_tokens`, como de 5 min (no distingue) | — |
| Velocidad (*fast mode*, D57) | `speed` | — | — | — |
| Duración | `duration_ms` | la del span | la del span | — |
| Coste informado | `cost_usd` (no se usa: se valora con D81) | `github.copilot.nano_aiu` (créditos = nano / 1e9) | `opencode.usage.cost_usd` | — |
| Sesión | `session.id` | `gen_ai.conversation.id` | `session.id` | `conversation.id` |
| Esfuerzo | `effort` | `gen_ai.request.reasoning.level` | el de la sesión (`session.get`) | `model_reasoning_effort` |
| Subagente | `agent_id` | `github.copilot.initiator` | sesión con `parentID` | — |
| Compactación | `query_source = compact` | `github.copilot.request.type = compaction` | `SessionCompaction.compact` con un `LLM.compile` dentro; su uso, total de la sesión menos lo ya contado (`04-acl.md` § opencode) | sus llamadas llegan, sin marca propia |
| Límite de contexto | `context_window_size` | models.dev | models.dev | models.dev |

Donde la entrada incluye la caché, el traductor resta la lectura y la escritura: en el contrato son disjuntas.

## Una llamada, una sola vez (D60)

- Reenvíos de la misma señal: misma clave, no se duplica.
- **VS Code con Copilot**: hereda la variable de Copilot CLI y puede escribir en el fichero una segunda copia (`service.name = copilot-chat`) de lo que ya envía por el puerto (`service.name = github-copilot`). Comparten `gen_ai.conversation.id`: si el agente ya cuenta esa conversación, se ignora la copia. Se mira al ir a encolar la copia, ya con su carpeta y nunca antes de una pasada, por si la otra llega después.
- `service.namespace = vscode.agent-host` distingue VS Code de la terminal.
- **Claude y Codex dentro de VS Code**: envían a un solo destino por sesión, según su código. Sin comprobar con cuenta real; es condición de P4.2b.

## Cuando no llega algo (D104)

| Estado | Cuándo | Qué se hace |
|---|---|---|
| **No llega telemetría** | A una herramienta detectada le falta la configuración de Forge, o ha cambiado; el puerto no atiende en dos pasadas seguidas del daemon (todas menos Copilot CLI, cuyo uso va por fichero; su carpeta sí llega por el puerto, y pasadas 24 h sus usos salen sin ella); o tres sesiones seguidas avisadas por un hook siguen sin ninguna señal una hora después (una sola puede ser abrir y cerrar sin escribir). Un aviso de Copilot no dice de cuál es: sin señales, cuenta para Copilot CLI si está instalado y, si no, para VS Code | Aviso a la persona y en Salud. `doctor --fix` repara la configuración y el servicio. Si están bien y las sesiones siguen sin señales, falta reiniciar la herramienta (con Copilot CLI, la aplicación del terminal) o su empresa fija la telemetría sin que Forge lo vea; el aviso pide primero reiniciar. Si la telemetría va a otro sitio porque la persona o su empresa lo decidió, no se toca: se dice que ese uso no se cuenta |
| **Faltan llamadas** | Pasan 24 h entre dos señales de trabajo de la herramienta (§ Equivalencias) sin ninguna llamada con tokens entre medias ni en la hora siguiente a la segunda (la señal de opencode sale antes que la respuesta), o hay huecos en `event.sequence` de Claude Code. Ese número es del proceso y cuenta todos sus eventos: si baja, es otro proceso y no un hueco; y no falta el que llegó con otra sesión, porque `/clear` abre una y sigue la cuenta | Aviso a la persona y en Salud. Sin tokens: revisar la tabla de equivalencias. Con huecos: señales que no llegaron; revisar el puerto y el servicio. Un hueco no se rellena: el estado vuelve a `ok` tras 24 h con llamadas y sin huecos nuevos |

**Motivos** (lista cerrada; el heartbeat y `tool_state` llevan el código, y el texto sale de `11-insights.md` § 7). De «No llega telemetría»: `config_missing` (falta o ha cambiado, sin otro destino), `port_closed` (el puerto no atiende), `other_destination` (la persona la envía a otro sitio), `managed` (la fija su empresa) y `sessions_without_signals`. De «Faltan llamadas»: `no_tokens` y `sequence_gaps`. `other_destination` y `managed` no cuentan como problema: se ven en Ajustes, Salud y `forge doctor`, y no salen como problema en `forge status`, la statusline, el toast, los contadores ni el checklist de cierre. `config_missing` no cuenta mientras se espera a que opencode quede libre (`12-telemetry.md` § Activación). Si se cumplen varios, vale el primero de esta lista: `managed`, `other_destination`, `port_closed`, `config_missing`, `sessions_without_signals`, `no_tokens`, `sequence_gaps`.

**Lo que Forge no puede saber.** Codex, opencode y el agente Local de VS Code no avisan de sus sesiones. Si su configuración está bien y no envían nada, no salta ningún estado. Por eso Ajustes enseña cuándo fue el último uso de cada herramienta, y no dice que esté recibiendo.

**Qué se recupera.** Con la tabla corregida, `forge resync` vuelve a traducir el **diario** (30 días) con un `parserRev` mayor (D56): sirve cuando el dato estaba guardado y se entendió mal. No se recupera lo que no está en el diario: una señal que no llegó, un registro que el fabricante renombró o un texto en un atributo que la tabla no conocía. Un número renombrado sí: su valor está en el diario (§ Seguridad y privacidad).
