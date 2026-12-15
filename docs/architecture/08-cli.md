# 08 · CLI y daemon (`forge`)

Un único binario Go por SO/arquitectura (más `forge-daemon.exe` en Windows, ver abajo). Sin runtime, sin CGO (`modernc.org/sqlite`), compilado con GoReleaser: `darwin/{amd64,arm64}`, `linux/{amd64,arm64}`, `windows/amd64`.

## Comandos

| Comando | Qué hace | UX |
|---|---|---|
| `forge setup [--yes] [--no-browser]` | Asistente: login (si no hay sesión o el equipo no está registrado) → crear `~/forge` → detectar harnesses → clave de Redmine (posponible: si no hay una válida la pide sin mostrarla, la envía con `PUT /v1/me/credentials/redmine` y, si el servidor la rechaza, explica el 422/409 y la vuelve a pedir; vacía, 502 o 503 la dejan pendiente con el motivo; usa el access token vigente, sin refrescarlo; sin terminal o con `--yes` no pregunta) → confirmar y activar su configuración (hoy VS Code; la statusline de Claude Code y el plugin de opencode llegan en P2.5) → instalar servicio → backfill del mes con resumen. El backfill lo hace el daemon en su primera pasada (lee desde el día 1); setup lo sigue en `state.db` (`sent_totals`, cola y última pasada) hasta 10 min y después lo deja en segundo plano. Sin terminal no pregunta y aplica la configuración | Bubble Tea + Huh; pasos con ✓, barra de progreso del backfill, resumen "N usos enviados" por harness con el coste que informa cada uno (con la imputación desplegada, P2.5: "N imputados solos / M sin tarea") |
| `forge login` / `logout` | Descubre Keycloak con `GET /v1/cli/config` (`{issuer, clientId}`, público): el CLI solo conoce la URL del servidor (`FORGE_SERVER_URL`, `server_url` de `config.toml` o, por defecto, `https://forge.devhi.com.es`). Device flow (scopes `openid offline_access`; abre el navegador con `--no-browser` para no hacerlo, muestra el código), comprueba la cuenta con `GET /v1/me` (403 → «pide el rol forge-user») y registra el dispositivo, idempotente: reutiliza el `deviceId` de `state.db` o casa por sha256 del id de máquina del SO (D123; `/etc/machine-id`, `IOPlatformUUID`, `MachineGuid`). Al terminar reanuda el envío bloqueado. `logout` revoca el refresh token en Keycloak (si hay red) y borra las credenciales; conserva cola y `deviceId` | Spinner + código grande; texto plano fuera de un terminal |
| `forge status` | Estado del daemon, último envío, cola pendiente, recolectores en pausa o con versión no probada (D104: «opencode 2.5: Forge aún no entiende esta versión. Lo que uses se guarda en opencode y se enviará al actualizar Forge.»), gasto del mes por suscripción; desde el día 25, días sin confirmar y días para la fecha objetivo de cierre (D50, D100). Lo lee de la caché de `GET /v1/me/context` | Tarjetas Lip Gloss, barras de gasto |
| `forge timesheet [date]` | Resumen en texto de «Horas» (líneas por tarea, sin tarea, estado) y abre `/timesheet` en el navegador. Sin fecha: el día pendiente más antiguo. (TUI completa: backlog, D69) | Tarjetas Lip Gloss |
| `forge use [<tarea Redmine \| issue>] [--until]` / `forge use --clear` | Contexto activo (override, D5; la lista sale de `GET /me/assign-targets`): "ahora estoy con esta tarea o issue" hasta `--until`, `--clear` o, por defecto, el final del día (D157); la statusline lo muestra | Selector difuso |
| `forge branch` (backlog, D69) | Buscar issue (GitHub) → crear y hacer checkout de rama vinculada `56-slug` (`gh issue develop` si `gh` está disponible; si no, API vía servidor) | Buscador con preview |
| `forge statusline` | Para Claude Code: lee JSON por stdin, ejecuta statusline previa si existía y añade al final el segmento Forge (`◆ #4821 hoy 11,30 €` con la tarea resuelta, `◇ sin tarea`, `◇ ayer sin confirmar`; desde el día 25, `◇ 2 días sin confirmar, cierre en 3 días`, contados hasta la fecha objetivo de cierre, D50, D100). Si `context_window.used_percentage` ≥ 70 %, añade `▲ contexto 78 %` (D91; el dato llega en el JSON, sin leer el transcript). Si algún recolector del equipo está en pausa, añade `◇ Forge no lee opencode 2.5` (D104; de cualquier harness, también de Claude Code) | < 50 ms, sin red (caché local) |
| `forge context [--json]` | Tarea resuelta para el repo y la rama actuales (o el contexto activo) + gasto de hoy + días sin confirmar + recolectores en pausa (D104) (desde la caché del daemon). Lo usa el plugin de opencode para el toast | < 50 ms, sin red |
| `forge doctor` | Diagnóstico: servicio activo, conectividad, token, versión mínima, cada recolector (detectado, versión del harness frente a su rango probado, estado: leyendo, versión no probada o en pausa con motivo y desde cuándo, fuente legible, último evento, registros malformados por motivo; D104; con una versión anterior al rango, recomienda actualizar el harness) y **VS Code** (D30): settings de telemetría presentes y apuntando a `~/forge/telemetry/vscode/`, `captureContent=false`, Agent Host sin activar, fichero escrito recientemente si hay sesiones de chat más nuevas (posteriores a la configuración y solo si Copilot Chat no está apagado en VS Code, ver 04-acl), tamaño < 200 MB, en WSL `server-env-setup` presente; aviso si hay workspaces `ssh-remote` (fuera del MVP, D76) y, si Remote-WSL acaba fuera del MVP (plan de D76), también de los `wsl`; **Claude Code**: aviso si `CLAUDE_CODE_SKIP_PROMPT_HISTORY` está activo (desactiva los transcripts); **opencode**: aviso si algún modelo del proveedor `litellm` no tiene precio (`cost`) en la configuración global de opencode (D101). Los fallos van también en el heartbeat → `/admin/health` (D133: el daemon repite las comprobaciones cada hora, sin la de conexión, y el heartbeat lleva el último informe, solo identificador, nivel y código). No hace el `--ensure` previo y sale con 1 si hay algún fallo | Checklist ✓/⚠/✗ con remedio sugerido (`forge doctor --fix` reaplica la config de los harnesses y reinstala el servicio si falla) |
| `forge update` | Instala la última versión publicada (firmada, D131) y reinicia el daemon con ella (§ Actualización) | Texto: versión anterior → nueva y estado del daemon |
| `forge resync --tool X --since AAAA-MM-DD` | Reinicia el cursor de un recolector y vuelve a leer desde esa fecha (inicio del día en Europe/Madrid; corrección de recolector D56 o canal recién mapeado D58). Anota la petición en `state.db` y la aplica el daemon en su siguiente pasada aceptada, como las que pide el servidor en la respuesta del heartbeat (solo el daemon escribe cursores). Un recolector en pausa **no** lo necesita: su cursor no avanzó (D104). No aplica a VS Code: su fichero se trunca tras leerlo | Confirmación en texto |
| `forge daemon [--ensure]` | Proceso de fondo (lo lanza el servicio). Uno por centro: retiene `~/forge/state/daemon.lock` (el SO lo suelta si muere); si ya hay otro, sale con código 3 (systemd lo reintenta y toma el relevo). `--ensure`: si no corre, lo arranca por el gestor de servicios si está instalado (`systemctl --user start`, `launchctl kickstart`, supervisor en Windows) y si no como proceso desacoplado. Cualquier comando `forge` (incluida la statusline) hace ese `--ensure` al empezar, sin salida ni fallo: segunda red si el servicio falla. No lo hacen `daemon`, `service`, `version`, `logout`, sin sesión iniciada ni con `FORGE_HOME` (desarrollo) o `FORGE_NO_ENSURE`; `login` lo hace al terminar | — |
| `forge service install\|uninstall\|status` | Oculto: instala, quita o comprueba el servicio de usuario (§ Servicio sin administrador). Lo usan `setup`, `doctor` y `uninstall` | Texto |
| `forge uninstall [--purge] [--yes]` | Deshace la instalación: servicio, binarios y config de harnesses (quita solo lo que puso Forge; las copias de seguridad se quedan); conserva `~/forge` para reinstalar sin perder cola ni cursores. `--purge` borra además `~/forge` (§ Desinstalación) | Confirmación |
| `forge debug fixtures --tool X` | Extrae muestras **anonimizadas** de fuentes locales para tests (sin contenido) | — |
| `forge debug schema --tool X` | Vuelca en `~/forge/diagnostics/` **solo la estructura** de la fuente (tablas, columnas, claves JSON, tipos de línea, recuentos; ningún valor) para diagnosticar un formato nuevo sin ver datos (D4, D104). Funciona también con el recolector en pausa. No envía nada: la persona lo revisa y lo adjunta a la incidencia | Ruta del fichero generado |

Estilo visual común (paquete `tui/theme`): paleta Hiberus/Forge, iconos `◆` (imputado) `◇` (sin tarea / pendiente), formato `es-ES`. Respetar `NO_COLOR` y terminales sin soporte (degradar a texto plano). Las microinteracciones (spinners, transiciones, confeti discreto al confirmar el día) nunca bloquean ni ralentizan comandos no interactivos.

## Daemon

Bucle cada 60 s (y al arrancar):
1. Para cada recolector detectado y no en pausa: `Collect(cursor)` → eventos, registros malformados y su recuento. Lo ejecuta un ejecutor común con la política de D104 (`04-acl.md` § Cambios de formato): formato no reconocido, más del 20 % de malformados (≥ 20 registros) o fuente activa sin datos 24 h → **pausa** sin guardar el cursor ni encolar esa pasada; un recolector en pausa se reintenta al arrancar y cada hora, y sale de la pausa en cuanto entiende la fuente. **Filtrar por canal** (D58): solo se encolan los `(tool, provider)` de la lista que publica el servidor (`GET /v1/ingest/channels`, cacheada); los demás se descartan y solo se cuenta cuántos por canal. La entrada exacta gana al comodín `*`. Si aún no tiene la lista (primer arranque sin red), **no lee**: espera a tenerla para no descartar nada por error.
2. Encolar en `queue` (SQLite local, tabla `outbox`, deduplicada por `eventId`).
3. Enviar lotes ≤ 500 (gzip) a `POST /v1/ingest/events`; borrar de la cola **todo el lote salvo los `rejected`** (`accepted`, `duplicated` y `superseded` ya están en el servidor); backoff exponencial (máx 15 min) si falla. **429** → esperar `Retry-After`. **401** sin refresco posible (`invalid_grant`) o **403** de dispositivo revocado → dejar de enviar (la cola se conserva) y mostrar «sesión caducada: `forge login`» o «dispositivo revocado» en `forge status`, la statusline y `doctor`. Los `rejected` pasan a `dead_letter` con su motivo, se cuentan en el heartbeat y no bloquean la cola. **Offline-first**: la cola persiste entre reinicios.
4. Refrescar caché de contexto (`GET /v1/me/context`) para los repos y ramas activos recientes y gasto de hoy.
5. Heartbeat (`POST /v1/devices/heartbeat`): versión, por recolector (versión del harness, rango probado, estado `ok | untested | paused`, motivo y desde cuándo, registros malformados por motivo, último evento), **contadores de canales descartados** → visible en SPA (Ajustes › Dispositivos, `/admin/health`) y en `doctor`. La respuesta trae `minCliVersion` y las **peticiones de relectura** pendientes del dispositivo (D104: `tool`, `since`, `minCliVersion`): el daemon se actualiza si hace falta, ejecuta el `resync` y lo confirma en el heartbeat siguiente.

## Errores y telemetría propia (D128, D130)

- **Errores**: `(T, error)` con contexto (`fmt.Errorf("…: %w", err)`); los esperados (fuente no reconocida, sin red, 401/403, registro malformado) son centinelas o tipos que el ejecutor y los comandos tratan con `errors.Is`/`errors.As`. `panic` solo ante invariantes rotas.
- **OpenTelemetry Go** (`go.opentelemetry.io/otel` + `contrib/exporters/autoexport`, puente `otelslog` para `log/slog`), configurado con las variables estándar `OTEL_*` y `service.name=forge-cli`. Spans por pasada del daemon y por recolector, por envío de lote y por comando; métricas `forge.cli.*` (eventos leídos, encolados, enviados, rechazados, tamaño de la cola) sin atributos de persona. **Solo exporta si `OTEL_EXPORTER_OTLP_ENDPOINT` está definido** (desarrollo, con el CLI lanzado desde Aspire); en los equipos de la gente no sale nada y el diagnóstico sigue siendo `~/forge/logs`, `forge status` y el heartbeat. Lo implanta P1.3b1.

## Centro Forge en el equipo (`~/forge`, D65)

Todo lo de Forge en el equipo vive en una carpeta visible del home: `~/forge` (Windows `%USERPROFILE%\forge`; cada distro WSL tiene la suya). Es fija y no configurable.

```
~/forge/
├─ README.md            qué es cada carpeta (lo genera Forge; en español)
├─ telemetry/           ficheros que los harnesses escriben para Forge
│  └─ vscode/copilot-chat.jsonl
├─ logs/                logs del daemon y del supervisor (`daemon-AAAA-MM-DD.log`, rotación diaria, 7 días)
├─ diagnostics/         salidas de `forge debug schema` y `forge debug fixtures` (D104); se revisan antes de compartirlas
├─ state/               estado interno, no tocar: state.db, credentials, daemon.lock, supervisor.lock
└─ config.toml          configuración del CLI (p. ej. statusline previa encadenada)
```

- **Regla de crecimiento**: todo lo nuevo que Forge necesite guardar en el equipo va en una carpeta de primer nivel con nombre en inglés y su línea en `README.md`. Nada fuera de `~/forge` salvo los binarios y la config de los harnesses.
- **Binarios** en la ubicación estándar del SO (`~/.local/bin`; Windows `%LOCALAPPDATA%\Programs\forge`), no en `~/forge`: es lo que espera el antivirus para una app de usuario (D64) y lo que añade el PATH.
- `state.db` (SQLite, migraciones con `PRAGMA user_version`, solo hacia delante): `device` (`deviceId` registrado, D123), `cursors`, `collector_state` (estado `ok | untested | paused`, motivo, desde, última actividad y último evento; D104), `outbox`, `context_cache`, `dead_letter`, `discarded_channels` (totales acumulados por canal para el heartbeat, D58), `settings` (lista de canales cacheada, bloqueo del envío), `resync_requests` (relecturas pendientes, de `forge resync` o del servidor), `resync_done` (las del servidor hechas, hasta confirmarlas en el heartbeat) y `sent_totals` (usos enviados y coste informado por herramienta, para el resumen de `forge setup`). En `settings` también el último informe de `doctor` y el `minCliVersion` del último heartbeat (D133). La caché de `gitctx` (ruta → repo, 10 min) vive en memoria del daemon.
- **Token**: `state/credentials` (JSON; DPAPI de usuario en Windows, `0600` en macOS/Linux, D64; escritura atómica). Solo el daemon refresca el token, a menos de 1 min de caducar, bajo `state/credentials.lock`: relee dentro del lock y solo llama a Keycloak si sigue a punto de caducar, así dos procesos no rotan el refresh token a la vez. `invalid_grant` o credenciales ausentes → envío bloqueado como «sesión caducada» sin perder la cola. Los demás comandos usan el access token vigente y, si el daemon no corre, lo arrancan con `--ensure`.
- **`config.toml`**: `server_url` (servidor de Forge); `[collectors]` con los umbrales de D104 (`malformed_ratio`, `malformed_min_records`, `active_without_data`, `future_skew`, `paused_retry`). `FORGE_SERVER_URL` gana. `FORGE_HOME` cambia la carpeta del centro solo para desarrollo y tests (el daemon de Aspire usa `.forge-dev/`); no se documenta a las personas.
- `forge uninstall` conserva `~/forge`; `--purge` lo borra.

## Servicio sin administrador (D6, D14)

| SO | Mecanismo | Detalle |
|---|---|---|
| macOS | LaunchAgent de usuario | `~/Library/LaunchAgents/com.hiberus.forge.plist`, `RunAtLoad`, `KeepAlive`, `ThrottleInterval` 10 s; `launchctl bootstrap gui/$UID` |
| Linux | `systemd --user` | `~/.config/systemd/user/forge.service` (`$XDG_CONFIG_HOME`), `Restart=on-failure`, `RestartSec=10`; `systemctl --user enable` + `restart`; `loginctl enable-linger` **no** (requiere admin): el daemon corre mientras haya sesión |
| WSL2 | **Bajo demanda**: `forge daemon --ensure` desde los ficheros de arranque del shell (bloque marcado en `~/.profile`, `~/.bashrc` y `~/.zshrc`, los que existan; si no hay ninguno, `~/.profile`), desde `~/.vscode-server/server-env-setup` (VS Code Remote) y desde cualquier comando `forge`, siempre con la ruta absoluta del binario (el `PATH` de esos arranques puede no tener `~/.local/bin`). El daemon **se detiene tras 30 min sin uso** en las fuentes de los harnesses (`Activity` de cada recolector, D104) y sale con 0, para no mantener encendida la máquina virtual de WSL. Si la distro tiene systemd, además el servicio de usuario de Linux: no relanza la salida limpia y `--ensure` lo arranca por `systemctl` | Cada distro = dispositivo propio. Lo que pase con WSL apagado no existe (no hay uso) |
| Windows | Clave `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (valor `Forge`) → `forge-daemon.exe` | `forge-daemon.exe` (`-H=windowsgui`, sin consola, junto a `forge.exe`) es un **supervisor** mínimo: uno por centro (`state/supervisor.lock`), lanza `forge.exe daemon` oculto (`CREATE_NO_WINDOW`) y lo relanza si termina (espera 1 s → 5 min, exponencial; vuelve a 1 s si el daemon duró ≥ 1 min), con log propio en `logs/`. Segunda red: `--ensure` desde cualquier comando `forge` arranca el supervisor. Sin tareas programadas |

macOS: LaunchAgent con `KeepAlive` (launchd relanza si cae). Linux: `Restart=on-failure` (un `kill` normal, SIGTERM, es una parada limpia y no se relanza; `kill -9` sí). Lo implementa `internal/service` (P1.6a).

`forge setup` instala; `forge doctor` verifica; `forge uninstall` deshace servicio y config de harnesses (con `--purge`, también `~/forge`; § Desinstalación).

## Actualización (`forge update`)

Lo implementa `internal/update` (P1.6b); la publicación la monta P1.7 con esta forma (D131):

- `GET /v1/cli/versions` (público) → `{latest, min}`; `min` es el mismo `minCliVersion` del heartbeat.
- `/downloads/<versión>/`: archivos de GoReleaser `forge_<versión>_<os>_<arch>.tar.gz` (`.zip` en Windows, con `forge.exe` y `forge-daemon.exe`), `checksums.txt` y `checksums.txt.sig` (firma ed25519 en base64 de `checksums.txt`).

Pasos:
1. Una sola actualización a la vez (`state/update.lock`; si está tomado, «ya hay una actualización en curso»). Una compilación de desarrollo (versión `dev`) no se actualiza.
2. Si `latest` no es posterior a la versión en uso, no hace nada. Si lo es: descarga `checksums.txt` y su firma, la **verifica con la clave pública embebida** (F117, D131), descarga el archivo de este SO y arquitectura, comprueba su SHA-256 y extrae los binarios junto a los actuales. Cualquier fallo deja los binarios como estaban.
3. macOS/Linux: `rename` atómico sobre el binario. Windows (no se puede sobrescribir un `.exe` en uso, pero sí renombrarlo): `forge.exe` → `forge.exe.old` y el nuevo en su sitio, igual con `forge-daemon.exe`; si el segundo falla, se deshace el primero. Los `.old` los borran el daemon y el supervisor al arrancar (y `forge update` al empezar).
4. **Señal de reinicio** (`internal/control`): fichero `state/restart` con un valor único. El daemon y el supervisor anotan el valor al arrancar y lo comprueban cada 2 s: una señal anterior a su arranque no cuenta y nadie la borra. El daemon termina la pasada en curso, cierra todo y vuelve con el binario nuevo: en macOS y Linux se **re-ejecuta** en el mismo proceso (mismo PID: launchd, systemd y el arranque bajo demanda de WSL no notan nada); en Windows sale y el supervisor, que también vio la señal, deja de relanzar el viejo, suelta su lock y arranca el `forge-daemon.exe` nuevo, que lanza el `forge.exe` nuevo (si el daemon no sale en 30 s, lo mata).
5. `forge update` espera hasta 45 s a que el daemon corra con la versión nueva (`state/daemon.json`: pid, versión y arranque, lo escribe el daemon al tomar su lock). Si no hay daemon (no había, o corría sin supervisor), lo arranca con `--ensure` cuando hay sesión iniciada.
6. **Auto-actualización**: si el heartbeat trae un `minCliVersion` mayor que la versión en uso, o una relectura que pide un CLI más nuevo, el daemon hace lo mismo al final de la pasada; si falla, lo reintenta cada hora. La relectura se aplica cuando el servidor la vuelve a mandar al daemon ya actualizado. Sin auto-actualización con `FORGE_HOME` (desarrollo).
7. Tras actualizar, el daemon reintenta los recolectores en pausa al arrancar: si la versión nueva entiende el formato, siguen desde su cursor (D104).

## Desinstalación (`forge uninstall`)

Lo implementa `internal/uninstall` (P1.6b). Pide confirmación (sin terminal, `--yes`) y sigue aunque falle un paso, para dejar el menor resto posible:
1. Quita el servicio (launchd y systemd además paran el daemon) y, si sigue un daemon o el supervisor, emite la **señal de parada** (`state/stop`): el daemon sale limpio y el supervisor no lo relanza. Espera hasta 40 s.
2. Quita de la configuración de los harnesses **solo lo que puso Forge**; las copias de seguridad (`*.forge-backup`) se quedan. VS Code: cada clave de Forge que conserve el valor de Forge vuelve al que tenía en la copia (el original anterior a Forge) o, si allí no estaba, se borra; una que la persona cambió después se queda. `server-env-setup` pierde el bloque de Forge (y se borra si solo tenía ese bloque y no hay copia). Los bloques de los ficheros de arranque del shell (WSL) los quita el servicio. La statusline de Claude Code y el plugin de opencode se añadirán aquí cuando `forge setup` los instale.
3. Borra los binarios (y los `.old`). En Windows el `forge.exe` en uso no se puede borrar: queda como `forge.exe.old` y el mensaje final pide borrar la carpeta. Quita también lo que registró `install.ps1` (`internal/installreg`): la carpeta del PATH del usuario y la entrada de «Aplicaciones instaladas», solo si apuntan a esta carpeta (D135).
4. Conserva `~/forge` (cola, cursores, credenciales) para reinstalar sin perder nada. `--purge` revoca la sesión en Keycloak (si hay red) y borra `~/forge`, solo si el daemon se ha parado (si no, lo volvería a crear).

## Configuración de harnesses (`harnesscfg`)

Siempre con **copia de seguridad** y cambios mínimos e idempotentes; `doctor` detecta si se revirtieron.

| Harness | Cambio |
|---|---|
| Claude Code | `~/.claude/settings.json` → `statusLine: {type: "command", command: "forge statusline"}`; si ya había una, se guarda en config Forge y se encadena (D33) |
| VS Code | settings de usuario: `github.copilot.chat.otel.*` (exportador a fichero en `~/forge/telemetry/vscode/copilot-chat.jsonl`, `captureContent=false`); **no** `chat.agentHost.otel.*` (D60, evita doble conteo); en WSL además `~/.vscode-server/server-env-setup` con `COPILOT_OTEL_*` y `forge daemon --ensure` (ver 04-acl). VS Code es de libre configuración (no hay políticas de IT): si algo se desconfigura, `doctor` lo detecta y `doctor --fix` lo repara |
| opencode v2 | Instalar plugin Forge (toast de contexto) en `~/.config/opencode/plugins/`, con la API de plugins v2 (`@opencode/plugin`, `api.toast.show`; los plugins v1 no cargan en v2, ver 04-acl) |
| Copilot CLI | Nada (se lee `session-store.db`) |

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
