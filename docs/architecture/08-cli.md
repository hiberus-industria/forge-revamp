# 08 · CLI y daemon (`forge`)

Un único binario Go por SO/arquitectura (más `forge-daemon.exe` en Windows, ver abajo). Sin runtime, sin CGO (`modernc.org/sqlite`), compilado con GoReleaser: `darwin`, `linux` y `windows`, cada uno en `amd64` y `arm64`.

## Comandos

| Comando | Qué hace | UX |
|---|---|---|
| `forge setup [--yes] [--no-browser]` | Asistente: login (si no hay sesión o el equipo no está registrado) → crear `~/forge` → detectar harnesses → clave de Redmine (posponible: si no hay una válida la pide sin mostrarla, la envía con `PUT /v1/me/credentials/redmine` y, si el servidor la rechaza, explica el 422/409 y la vuelve a pedir; vacía, 502 o 503 la dejan pendiente con el motivo; usa el access token vigente, sin refrescarlo; sin terminal o con `--yes` no pregunta) → instalar el servicio y comprobar que el puerto atiende → activar su telemetría, la statusline de Claude Code y el plugin de opencode, y decir qué se ha cambiado (D211, § Configuración de harnesses) → resumen de lo activado. En WSL sin systemd ofrece activarlo, sin obligar. Si una herramienta ya envía su telemetría a otro sitio, o el puerto está ocupado, no la toca y lo dice. Sin terminal no pregunta y aplica la configuración | Bubble Tea + Huh; pasos con ✓; al final, qué herramientas cuentan y cuáles hay que reiniciar para que empiecen |
| `forge login` / `logout` | Descubre Keycloak con `GET /v1/cli/config` (`{issuer, clientId}`, público): el CLI solo conoce la URL del servidor (`FORGE_SERVER_URL`, `server_url` de `config.toml` o, por defecto, `https://forge.devhi.com.es`). Device flow (scopes `openid offline_access`; abre el navegador con `--no-browser` para no hacerlo, muestra el código), comprueba la cuenta con `GET /v1/me` (403 → «pide el rol forge-user») y registra el dispositivo, idempotente: reutiliza el `deviceId` de `state.db` o casa por sha256 del id de máquina del SO (D123; `/etc/machine-id`, `IOPlatformUUID`, `MachineGuid`). Al terminar reanuda el envío bloqueado. `logout` revoca el refresh token en Keycloak (si hay red) y borra las credenciales; conserva cola y `deviceId` | Spinner + código grande; texto plano fuera de un terminal |
| `forge status` | Estado del daemon, último envío, cola pendiente, herramientas sin telemetría o con llamadas que faltan (D104: «No llega la telemetría de opencode. Ejecuta `forge doctor --fix`.»), gasto del mes por suscripción y días sin confirmar; desde el día 25, también los días para la fecha objetivo de cierre (D50, D100). Lo lee de la caché de `GET /v1/me/context` | Tarjetas Lip Gloss |
| `forge timesheet [date]` | Resumen en texto de «Horas» (líneas por tarea, sin tarea, estado) y abre `/timesheet` en el navegador. Sin fecha: el día pendiente más antiguo. (TUI completa: backlog, D69) | Texto, una línea por tarea |
| `forge use [<tarea Redmine \| issue>] [--until]` / `forge use --clear` | Contexto activo (override, D5; la lista sale de `GET /me/assign-targets`): "ahora estoy con esta tarea o issue" hasta `--until`, `--clear` o, por defecto, el final del día (D157); la statusline lo muestra | Selector que se filtra al escribir |
| `forge branch` (backlog, D69) | Buscar issue (GitHub) → crear y hacer checkout de rama vinculada `56-slug` (`gh issue develop` si `gh` está disponible; si no, API vía servidor) | Buscador con preview |
| `forge statusline` | Para Claude Code: lee JSON por stdin, ejecuta statusline previa si existía y añade al final el segmento Forge (`◆ #4821 hoy 11,30 €` con la tarea resuelta, `◇ sin tarea`, `◇ ayer sin confirmar`; desde el día 25, `◇ 2 días sin confirmar, cierre en 3 días`, contados hasta la fecha objetivo de cierre, D50, D100). Si `context_window.used_percentage` ≥ 70 %, añade `▲ contexto 78 %` (D91; el dato llega en el JSON). Si falta la telemetría de alguna herramienta del equipo, añade `◇ Forge no recibe opencode` o `◇ faltan llamadas de opencode` (D104; de cualquiera, también de Claude Code) | < 50 ms, sin red (caché local) |
| `forge context [--json]` | Tarea resuelta para el repo y la rama actuales (o el contexto activo) + gasto de hoy + días sin confirmar + herramientas sin telemetría o con llamadas que faltan (D104), desde la caché del daemon. Lo usa el plugin de opencode para el toast: `--json` da `{repo, branch, known, context, segments: [{kind, text}]}` con `kind` `target \| unresolved \| reminder \| telemetry \| restart \| blocked` | < 50 ms, sin red |
| `forge doctor` | Diagnóstico: servicio activo, puerto de telemetría atendido, conectividad, token, versión mínima y, por **herramienta**: detectada y su versión, configuración de telemetría presente y apuntando a Forge, si la fija la empresa (D30), última señal y última llamada recibidas, estado (D104), registros malformados por motivo y atributos desconocidos por nombre. Además: tamaño del diario; **opencode**: aviso si algún modelo del proveedor `litellm` no tiene precio (`cost`) en su configuración global (D101). Los fallos van también en el heartbeat → `/admin/health` (D133: el daemon repite las comprobaciones cada hora, sin la de conexión, y el heartbeat lleva el último informe, solo identificador, nivel y código). No hace el `--ensure` previo y sale con 1 si hay algún fallo | Checklist ✓/⚠/✗ con remedio sugerido (`forge doctor --fix` reaplica la config de los harnesses y reinstala el servicio si falla) |
| `forge update` | Instala la última versión publicada (firmada, D131) y reinicia el daemon con ella (§ Actualización) | Texto: versión instalada → nueva y estado del daemon |
| `forge resync --tool X --since AAAA-MM-DD` | Vuelve a traducir el diario local desde esa fecha (inicio del día en Europe/Madrid; como mucho 30 días atrás): tabla de equivalencias corregida (D56) o canal recién mapeado (D58). Anota la petición en `state.db` y la aplica el daemon en su siguiente pasada, como las que pide el servidor en la respuesta del heartbeat (solo el daemon escribe cursores) | Confirmación en texto |
| `forge daemon [--ensure]` | Proceso de fondo (lo lanza el servicio). Uno por centro: retiene `~/forge/state/daemon.lock` (el SO lo suelta si muere); si ya hay otro, sale con código 3 (systemd lo reintenta y toma el relevo). `--ensure`: si falta el daemon o, donde lo hay, el guardián (`state/supervisor.lock`), arranca lo que falte por el gestor de servicios si está instalado (`systemctl --user start`, `launchctl kickstart`, el guardián en Windows y en WSL sin systemd) y si no como proceso desacoplado. Cualquier comando `forge` (incluida la statusline) hace ese `--ensure` al empezar, sin salida ni fallo: segunda red si el servicio falla. No lo hacen `daemon`, `service`, `setup`, `doctor`, `update`, `uninstall`, `version`, `logout`, sin sesión iniciada ni con `FORGE_HOME` (desarrollo) o `FORGE_NO_ENSURE`; `login` lo hace al terminar | — |
| `forge receiver`, `forge hook` | Ocultos. El receptor (lo lanzan launchd, systemd o el guardián) y lo que ejecutan los hooks de las herramientas: lee su JSON por stdin, se queda con sesión, subagente y carpeta y se lo manda al receptor; si el puerto no contesta, reintenta 2 s y sale sin fallo, para no molestar a la herramienta (`12-telemetry.md` § Carpeta, repo y rama) | — |
| `forge service install\|uninstall\|status` | Oculto: instala, quita o comprueba el servicio de usuario (§ Servicio sin administrador). Lo usan `setup`, `doctor` y `uninstall` | Texto |
| `forge uninstall [--purge] [--yes]` | Deshace la instalación: servicio, binarios y config de harnesses (quita solo lo que puso Forge; las copias de seguridad se quedan); conserva `~/forge` para reinstalar sin perder cola ni diario. `--purge` borra además `~/forge` (§ Desinstalación) | Confirmación |

Estilo visual común (paquete `tui/theme`): paleta Hiberus/Forge, iconos `◆` (imputado) `◇` (sin tarea / pendiente), formato `es-ES`. Respetar `NO_COLOR` y terminales sin soporte (degradar a texto plano). La statusline arranca el binario entero en cada pintado: ningún `init` puede hacer E/S cara (por eso `github.com/atotto/clipboard`, que `huh` arrastra, va con un `replace` a `cli/third_party/clipboard` que detecta las utilidades al copiar, no al arrancar, donde cuesta ~66 ms en WSL). Las microinteracciones (spinners, transiciones) nunca bloquean ni ralentizan comandos no interactivos.

## Procesos

| Proceso | Qué hace |
|---|---|
| **Receptor** | Atiende el puerto de telemetría y escribe el diario (`12-telemetry.md`). Aparte del daemon, para que nada de lo que hace este lo pare |
| **Daemon** (`forge daemon`) | Traduce el diario, lee git, envía al servidor y refresca la caché de contexto |
| **Guardián** (`forge-daemon.exe`; en WSL sin systemd, el mismo código dentro de `forge`) | Tiene el puerto donde el sistema no puede tenerlo, y lanza y relanza al receptor y al daemon |

## Daemon

Bucle cada 60 s (y al arrancar):
1. Pasar al diario lo nuevo del fichero de Copilot CLI, con la misma lista blanca, y traducir lo nuevo del diario, por herramienta y desde su cursor (`04-acl.md` § ACL de harnesses): usos, registros malformados y su recuento. Un registro malformado se descarta y no para a los demás. **Filtrar por canal** (D58): solo se encolan los `(tool, provider)` de la lista que publica el servidor (`GET /v1/ingest/channels`, cacheada; antes de una relectura se vuelve a pedir); los demás se descartan y solo se cuenta cuántos por canal. La entrada exacta gana al comodín `*`. Si aún no tiene la lista (primer arranque sin red), **no traduce**: espera a tenerla para no descartar nada por error; el diario lo guarda mientras tanto. Después revisa el estado de cada herramienta (D104).
2. Encolar en `queue` (SQLite local, tabla `outbox`, deduplicada por `eventId`).
3. Enviar lotes ≤ 500 (gzip) a `POST /v1/ingest/events`; borrar de la cola **todo el lote salvo los `rejected`** (`accepted`, `duplicated` y `superseded` ya están en el servidor); backoff exponencial (máx 15 min) si falla. **429** → esperar `Retry-After`. **401** sin refresco posible (`invalid_grant`) o **403** de dispositivo revocado → parar el envío (la cola se conserva) y decir en `forge status`, la statusline y `doctor` que la sesión ha caducado (con `forge login`) o que el dispositivo está revocado. Los `rejected` pasan a `dead_letter` con su motivo, se cuentan en el heartbeat y no bloquean la cola, salvo los `before_launch` (D214), que se borran sin apartarlos: no son un fallo. **Offline-first**: la cola persiste entre reinicios.
4. Refrescar caché de contexto (`GET /v1/me/context`, P2.5): `~/forge/state/context.json`, una entrada por repo y rama (TTL 5 min) más la de sin repo, con las herramientas sin telemetría o con llamadas que faltan y el bloqueo del envío. Qué repos y ramas lo dicen la statusline y `forge context`: cada lectura anota su clave en `state/context-wanted/` y el daemon refresca las pedidas en las últimas 8 h; entre pasadas, cada 5 s pide las que aún no tiene (la tarea sale en segundos en una rama nueva). `forge use` la escribe en el acto. La escriben el daemon y `forge use` con un lock; los lectores no esperan (sustitución atómica). La statusline lee repo y rama de `.git` sin lanzar git; los alias de host SSH no se traducen (`ssh -G` es lento).
5. Heartbeat (`POST /v1/devices/heartbeat`): versión, por herramienta (detectada, su versión, estado `ok | no_telemetry | missing_calls`, motivo y desde cuándo, registros malformados por motivo, último uso), **contadores de canales descartados** → visible en SPA (Ajustes › Dispositivos, `/admin/health`) y en `doctor`. La respuesta trae `minCliVersion` y las **peticiones de relectura** pendientes del dispositivo (D104: `tool`, `since`, `minCliVersion`): el daemon se actualiza si hace falta, ejecuta el `resync` y lo confirma en el heartbeat siguiente.

## Errores y telemetría propia (D128, D130)

- **Errores**: `(T, error)` con contexto (`fmt.Errorf("…: %w", err)`); los esperados (sin red, 401/403, registro malformado) son centinelas o tipos que el ejecutor y los comandos tratan con `errors.Is`/`errors.As`. `panic` solo ante invariantes rotas.
- **OpenTelemetry Go** (`go.opentelemetry.io/otel` + `contrib/exporters/autoexport`, puente `otelslog` para `log/slog`), configurado con las variables estándar `OTEL_*` y `service.name=forge-cli`. Spans por pasada del daemon y por herramienta, por envío de la cola, por refresco del contexto, por `doctor` periódico y por actualización; métricas `forge.cli.*` (señales recibidas, usos encolados, enviados, rechazados, tamaño de la cola) sin atributos de persona. **Solo exporta si `OTEL_EXPORTER_OTLP_ENDPOINT` está definido y no apunta al propio receptor** (desarrollo, con el CLI lanzado desde Aspire; opencode pasa a sus plugins la variable que Forge le pone); en los equipos de la gente no sale nada y el diagnóstico es `~/forge/logs`, `forge status` y el heartbeat. No tiene que ver con la telemetría de las herramientas, que va al receptor.

## Centro Forge en el equipo (`~/forge`, D65)

Todo lo que Forge guarda en el equipo vive en una carpeta visible del home: `~/forge` (Windows `%USERPROFILE%\forge`; cada distro WSL tiene la suya). Es fija y no configurable.

```
~/forge/
├─ README.md            qué es cada carpeta (lo genera Forge; en español)
├─ telemetry/           diario de señales (un fichero por día y proceso, 30 días) y el fichero que escribe Copilot CLI; solo metadatos (D4)
├─ logs/                logs del receptor, del daemon y del guardián (`daemon-AAAA-MM-DD.log`, rotación diaria, 7 días)
├─ state/               estado interno, no tocar: state.db, context.json (caché de imputación y gasto), credentials, daemon.lock, supervisor.lock
└─ config.toml          configuración del CLI (servidor de Forge y plazos de D104)
```

- **Regla de crecimiento**: todo lo nuevo que Forge necesite guardar en el equipo va en una carpeta de primer nivel con nombre en inglés y su línea en `README.md`. Nada fuera de `~/forge` salvo los binarios, la config de los harnesses, el servicio de usuario (`08-cli.md` § Servicio sin administrador) y, en Windows, el PATH y la entrada de «Aplicaciones instaladas».
- **Binarios** en la ubicación estándar del SO (`~/.local/bin`; Windows `%LOCALAPPDATA%\Programs\forge`), no en `~/forge`: es lo que espera el antivirus para una app de usuario (D64) y lo que añade el PATH.
- `state.db` (SQLite, migraciones con `PRAGMA user_version`, solo hacia delante): `cursors` (posición en el diario por herramienta y en el fichero de Copilot CLI), `tool_state` (estado `ok | no_telemetry | missing_calls`, motivo, desde, última señal y último uso; D104), `waiting_calls` (llamadas que esperan su carpeta, como mucho 24 h), `session_totals` (lo ya contado de cada sesión de opencode, con su línea base, para calcular las compactaciones; `04-acl.md` § opencode), `outbox`, `dead_letter`, `discarded_channels` (totales acumulados por canal para el heartbeat, D58; una relectura no los vuelve a sumar y los de un canal que entra en la lista se borran), `settings` (`deviceId` registrado, D123; lista de canales cacheada; bloqueo del envío; hora en que se activó cada herramienta, para el aviso de reiniciarla y la línea base de opencode), `resync_requests` (relecturas pendientes, de `forge resync` o del servidor), `resync_done` (las del servidor hechas, hasta confirmarlas en el heartbeat) y `sent_totals` (usos enviados y coste informado por herramienta). En `settings` también el último informe de `doctor` y el `minCliVersion` del último heartbeat (D133). La caché de `gitctx` (ruta → repo, 10 min) vive en memoria del daemon.
- **Token**: `state/credentials` (JSON; DPAPI de usuario en Windows, `0600` en macOS/Linux, D64; escritura atómica). Solo el daemon refresca el token, a menos de 1 min de caducar, bajo `state/credentials.lock`: relee dentro del lock y solo llama a Keycloak si sigue a punto de caducar, así dos procesos no rotan el refresh token a la vez. `invalid_grant` o credenciales ausentes → envío bloqueado como «sesión caducada» sin perder la cola. Los demás comandos usan el access token vigente y, si el daemon no corre, lo arrancan con `--ensure`.
- **`config.toml`**: `server_url` (servidor de Forge); `[telemetry]` con los plazos de D104 (`missing_calls_after`, 24 h; `future_skew`, 1 h). `FORGE_SERVER_URL` gana. `FORGE_HOME` cambia la carpeta del centro solo para desarrollo y tests (el daemon de Aspire usa `.forge-dev/`); no se documenta a las personas.
- `forge uninstall` conserva `~/forge`; `--purge` lo borra.

## Servicio sin administrador (D6, D14)

El puerto lo tiene el sistema donde puede (`12-telemetry.md` § El puerto no se cierra nunca).

| SO | Mecanismo | Detalle |
|---|---|---|
| macOS | Dos LaunchAgents de usuario en `~/Library/LaunchAgents/com.hiberus.forge*.plist`: receptor y daemon | Receptor: `Sockets`, `inetdCompatibility {Wait: true}`, `RunAtLoad`, `KeepAlive`, `ThrottleInterval` 1 s. Daemon: `RunAtLoad`, `KeepAlive`, `ThrottleInterval` 10 s. `launchctl bootstrap gui/$UID` |
| Linux y WSL con systemd | `systemd --user`: `.socket` y `.service` del receptor, y `forge.service` del daemon, en `~/.config/systemd/user/` (`$XDG_CONFIG_HOME`) | Receptor: `StartLimitIntervalSec=0`. Daemon: `Restart=on-failure`, `RestartSec=10`. `systemctl --user enable` + `restart`; `loginctl enable-linger` **no** (requiere admin): corren mientras haya sesión |
| WSL sin systemd | El guardián, arrancado por `forge daemon --ensure` desde los ficheros de arranque del shell (bloque marcado en `~/.profile`, `~/.bashrc` y `~/.zshrc`, los que existan; si no hay ninguno, `~/.profile`), desde el hook `SessionStart` de Claude Code y desde cualquier comando `forge`, siempre con la ruta absoluta del binario (el `PATH` de esos arranques puede no tener `~/.local/bin`) | Se queda en marcha mientras la distro lo esté. Cada distro = dispositivo propio. Lo que pase con WSL apagado no existe (no hay uso) |
| Windows | Clave `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (valor `Forge`) → `forge-daemon.exe` | `forge-daemon.exe` (`-H=windowsgui`, sin consola, junto a `forge.exe`) es el **guardián**: uno por centro (`state/supervisor.lock`), tiene el puerto, lanza el receptor y `forge.exe daemon` ocultos (`CREATE_NO_WINDOW`) y los relanza si terminan (el receptor, al instante; el daemon espera 1 s → 5 min, exponencial, y vuelve a 1 s si duró ≥ 1 min), con log propio en `logs/`. Segunda red: `--ensure` desde cualquier comando `forge` arranca el guardián. Sin tareas programadas |

En Linux, un `kill` normal (SIGTERM) del daemon es una parada limpia y no se relanza; `kill -9` sí. Lo implementa `internal/service`.

`forge setup` instala; `forge doctor` verifica; `forge uninstall` deshace servicio y config de harnesses (con `--purge`, también `~/forge`; § Desinstalación).

## Actualización (`forge update`)

Lo implementa `internal/update`. Forma de la publicación (D131):

- `GET /v1/cli/versions` (público) → `{latest, min}`; `min` es el mismo `minCliVersion` del heartbeat.
- `/downloads/<versión>/`: archivos de GoReleaser `forge_<versión>_<os>_<arch>.tar.gz` (`.zip` en Windows, con `forge.exe` y `forge-daemon.exe`), `checksums.txt` y `checksums.txt.sig` (firma ed25519 en base64 de `checksums.txt`).

Pasos:
1. Una sola actualización a la vez (`state/update.lock`; si está tomado, «ya hay una actualización en curso»). Una compilación de desarrollo (versión `dev`) no se actualiza.
2. Si `latest` no es posterior a la versión en uso, no hace nada. Si lo es: descarga `checksums.txt` y su firma, la **verifica con la clave pública embebida** (F117, D131), descarga el archivo de este SO y arquitectura, comprueba su SHA-256 y extrae los binarios junto a los actuales. Cualquier fallo deja los binarios como estaban.
3. macOS/Linux: `rename` atómico sobre el binario. Windows (no se puede sobrescribir un `.exe` en uso, pero sí renombrarlo): `forge.exe` → `forge.exe.<versión>.old` y el nuevo en su sitio, igual con `forge-daemon.exe`; si el segundo falla, se deshace el primero. El nombre lleva la versión que se aparta porque el guardián puede seguir corriendo desde uno anterior, que no se puede borrar ni sustituir. Los `.old` que no están en uso los borran el daemon y el guardián al arrancar (y `forge update` al empezar).
4. **Señal de reinicio** (`internal/control`): fichero `state/restart` con un valor único. Cada proceso anota el valor al arrancar y lo comprueba cada 2 s: una señal anterior a su arranque no cuenta y nadie la borra. El daemon termina la pasada en curso, cierra todo y vuelve con el binario nuevo: en macOS y Linux se **re-ejecuta** en el mismo proceso (mismo PID: launchd y systemd no notan nada); en Windows sale y el guardián lanza el `forge.exe` nuevo (si no sale en 30 s, lo mata). El **receptor** se releva sin cerrar el puerto y vuelve a atender en menos de 2 s. El **guardián** solo se renueva si cambia él mismo, al arrancar el equipo o tras 10 min sin recibir nada (`12-telemetry.md`).
5. `forge update` espera hasta 45 s a que el daemon corra con la versión nueva (`state/daemon.json`: pid, versión y arranque, lo escribe el daemon al tomar su lock). Si no hay daemon (no había, o corría sin servicio), lo arranca con `--ensure` cuando hay sesión iniciada.
6. **Auto-actualización**: si el heartbeat trae un `minCliVersion` mayor que la versión en uso, o una relectura que pide un CLI más nuevo, el daemon hace lo mismo al final de la pasada; si falla, lo reintenta cada hora. La relectura se aplica cuando el servidor la vuelve a mandar al daemon ya actualizado. Sin auto-actualización con `FORGE_HOME` (desarrollo).
7. Al arrancar con una versión distinta de la última que corrió, **el daemon nuevo** instala o actualiza el servicio (receptor, `.socket` y, en WSL sin systemd, el guardián), comprueba que el puerto atiende y solo entonces reaplica la configuración de las herramientas (§ Configuración de harnesses). Si algo es distinto, lo cuenta a la persona y dice qué herramientas hay que reiniciar (D211). Lo hace el nuevo porque el anterior no conoce estos pasos. También borra de `dead_letter` los `before_launch` que apartó el anterior (D214).

## Desinstalación (`forge uninstall`)

Lo implementa `internal/uninstall`. Pide confirmación (sin terminal, `--yes`) y sigue aunque falle un paso, para dejar el menor resto posible:
1. Quita el servicio (launchd y systemd además paran los procesos) y, si sigue alguno, emite la **señal de parada** (`state/stop`): salen limpios y el guardián no los relanza. Espera hasta 40 s.
2. Quita de la configuración de los harnesses **solo lo que puso Forge**; las copias de seguridad (`*.forge-backup`) se quedan. Cada clave de Forge que conserve el valor de Forge vuelve al que tenía en la copia (el original, sin Forge) o, si allí no estaba, se borra; una que la persona haya cambiado se queda. Incluye la telemetría, los hooks, la variable de Copilot CLI, la statusline de Claude Code y el plugin de opencode. Los bloques de los ficheros de arranque del shell (WSL) los quita el servicio.
3. Borra los binarios (y los `.old`). En Windows el `forge.exe` en uso no se puede borrar: queda como `forge.exe.old` y el mensaje final pide borrar la carpeta. Quita también lo que registró `install.ps1` (`internal/installreg`): la carpeta del PATH del usuario y la entrada de «Aplicaciones instaladas», solo si apuntan a esta carpeta (D135).
4. Conserva `~/forge` (cola, diario, credenciales) para reinstalar sin perder nada. `--purge` revoca la sesión en Keycloak (si hay red) y borra `~/forge`, solo si el daemon se ha parado (si no, lo volvería a crear).

## Configuración de harnesses (`harnesscfg`)

Siempre con **copia de seguridad** y cambios mínimos e idempotentes; `doctor` detecta si se revirtieron.

Lo que activa la telemetría de cada herramienta está en `12-telemetry.md` § Activación, y los hooks de carpeta, en su § Carpeta, repo y rama. Además:

| Harness | Cambio |
|---|---|
| Claude Code | `~/.claude/settings.json` (o `$CLAUDE_CONFIG_DIR`) → `statusLine: {type: "command", command: "forge statusline"}`, conservando `padding`; si la persona tiene la suya, se guarda en `~/forge/state/claude-statusline.json`, se encadena (D33) y `forge uninstall` la restaura |
| opencode v2 | Plugin Forge (toast con la tarea, los días sin confirmar y las herramientas sin telemetría o con llamadas que faltan) en `~/.config/opencode/plugins/forge/tui.js`, con la API de plugins v2 (`04-acl.md` § opencode v2). Lanza `forge context --json` (con la ruta del binario) al arrancar la TUI y tras cada respuesta, y solo avisa si algo cambió |

La edición de JSONC conserva los comentarios (`tailscale/hujson`). Si algo se desconfigura, `doctor` lo detecta y `doctor --fix` lo repara.

## Instalación en un comando

```bash
curl -fsSL https://forge.devhi.com.es/install.sh | bash        # macOS, Linux, WSL
```
```powershell
irm https://forge.devhi.com.es/install.ps1 | iex               # Windows
```

El script (corto y legible, sin ofuscar; `server/install/`, lo sirve forge-api tal cual): detecta SO/arch → pide `latest` a `GET /v1/cli/versions` → descarga de `/downloads/<version>/…` → verifica SHA-256 (solo eso: la firma la comprueban el servidor antes de servir, D134, `forge update` y la auto-actualización, D132) → instala en `~/.local/bin` (o `%LOCALAPPDATA%\Programs\forge` + PATH de usuario en `HKCU\Environment`, conservando `REG_EXPAND_SZ`, + entrada en "Aplicaciones instaladas") → ejecuta `forge setup` (bajo `curl | bash`, con `</dev/tty`; sin terminal, lo pide al final). Si Forge ya está instalado, en vez de copiar ejecuta `forge update` y después `forge setup` (D135). En macOS/Linux no toca los ficheros del shell: si `~/.local/bin` no está en el PATH, lo avisa. Variables opcionales: `FORGE_VERSION`, `FORGE_INSTALL_DIR` (solo `install.sh`) y `FORGE_URL` (probar contra otro servidor; también pasa a `forge setup` como `FORGE_SERVER_URL`). Nada requiere admin ni firma de código (D64, ver 10 § Distribución sin firma).

## Distribución

GitHub Actions (`.github/workflows/cli-release.yml`) + GoReleaser (`cli/.goreleaser.yaml`) en tag `cli-vX.Y.Z` (D136): lint y tests (también los de Windows) → archivos para linux, darwin y windows en amd64 y arm64 (`-X main.version=X.Y.Z`, `-s -w`, sin UPX; en Windows con recurso de versión desde `cli/winres/` y `forge-daemon.exe` con `-H=windowsgui`) y `checksums.txt` → firma ed25519 con `cli/tools/releasesign` y el secreto `FORGE_RELEASE_SIGNING_KEY` (D131; falla si el secreto no es la pareja de la clave embebida) → release en GitHub con todo. El servidor hace de **proxy** de esa release en `/downloads/<versión>/…`: descarga, verifica firma y SHA-256 antes de cachear y sirve (D134); `latest` es la release `cli-v*` más alta con firma válida. No depende de la GitHub App; requiere que las releases sean públicas (el repo lo es) y salida HTTPS del servidor a GitHub. El servidor publica `GET /v1/cli/versions` (`{latest, min}`) y `minCliVersion` en el heartbeat.
