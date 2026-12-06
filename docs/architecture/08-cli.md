# 08 · CLI y daemon (`forge`)

Un único binario Go por SO/arquitectura (más `forge-daemon.exe` en Windows, ver abajo). Sin runtime, sin CGO (`modernc.org/sqlite`), compilado con GoReleaser: `darwin/{amd64,arm64}`, `linux/{amd64,arm64}`, `windows/amd64`.

## Comandos

| Comando | Qué hace | UX |
|---|---|---|
| `forge setup` | Asistente: login → crear `~/forge` → detectar harnesses → activar telemetría/statusline/plugin → clave Redmine → login de GitHub (de `gh` si está; si no, se pide) → **carpetas de proyectos** (crear `~/forge/projects/<client>/<project>/` de sus proyectos en Redmine, D62) → instalar servicio → backfill del mes con resumen | Bubble Tea + Huh; pasos con ✓ animados, barra de progreso del backfill, resumen "N imputados solos / M sin proyecto" |
| `forge login` / `logout` | Device flow Keycloak (abre navegador, muestra código) y registro de dispositivo | Spinner + código grande |
| `forge status` | Estado del daemon, último envío, cola pendiente, consumo del mes por plan | Tarjetas Lip Gloss, barras de consumo |
| `forge timesheet [date]` | Resumen en texto de "Mi día" (líneas por proyecto, sin proyecto, estado) y abre `/timesheet` en el navegador. Sin fecha: el día pendiente más antiguo. (TUI completa: backlog, D69) | Tarjetas Lip Gloss |
| `forge folders` | Crear/ver `~/forge/projects/<client>/<project>/` de mis proyectos (D62). En WSL, si existe la carpeta de Windows, crea `~/forge/projects` como enlace a ella | Multiselección |
| `forge assign [ruta]` | Asignar la carpeta actual (o la indicada) a un proyecto como regla personal (atajo de "siempre esta carpeta"; `POST /v1/me/rules`) | Selector difuso |
| `forge use <project> [--until]` / `forge use --clear` | Contexto activo (override, D5) | Selector difuso |
| `forge branch` (backlog, D69) | Buscar issue (GitHub) → crear y hacer checkout de rama vinculada `56-slug` (`gh issue develop` si `gh` está disponible; si no, API vía servidor) | Buscador con preview |
| `forge statusline` | Para Claude Code: lee JSON por stdin, ejecuta statusline previa si existía y añade segmento Forge (`◆ Cliente › Proyecto › #tarea · hoy X €`, `◇ sin proyecto · forge timesheet`, `◇ ayer sin confirmar · forge timesheet`) | < 50 ms, sin red (caché local) |
| `forge context [--json]` | Contexto resuelto de la carpeta actual + gasto de hoy + días sin confirmar (desde la caché del daemon). Lo usa el plugin de opencode para el toast | < 50 ms, sin red |
| `forge doctor` | Diagnóstico: servicio activo, conectividad, token, versión mínima, cada recolector (detectado, fuente legible, último evento) y **VS Code** (D30): settings de telemetría presentes y apuntando a `~/forge/telemetry/vscode/`, `captureContent=false`, Agent Host sin activar, fichero escrito recientemente si hay sesiones de chat más nuevas, tamaño < 200 MB, en WSL `server-env-setup` presente; aviso si hay workspaces `ssh-remote` (fuera del MVP, D76). Los fallos van también en el heartbeat → `/admin/health` | Checklist ✓/⚠/✗ con remedio sugerido (`forge doctor --fix` reaplica la config) |
| `forge update` | Auto-actualización desde `/downloads` | — |
| `forge resync --tool X --since DATE` | Reinicia el cursor de un recolector y vuelve a leer (corrección de recolector D56 o canal recién mapeado D58). No aplica a VS Code: su fichero se trunca tras leerlo | Barra de progreso |
| `forge daemon [--ensure]` | Proceso de fondo (lo lanza el servicio). `--ensure`: lo arranca en segundo plano si no corre (lockfile en `~/forge/state/`). Cualquier comando `forge` (incluida la statusline) hace un `--ensure` barato al empezar: segunda red si el servicio falla | — |
| `forge uninstall [--purge]` | Deshace la instalación: servicio, binarios y config de harnesses (restaura copias); conserva `~/forge` para reinstalar sin perder cola ni cursores. `--purge` borra además `~/forge` **salvo `projects/`**, que nunca se toca | Confirmación |
| `forge debug fixtures --tool X` | Extrae muestras **anonimizadas** de fuentes locales para tests (sin contenido) | — |

Estilo visual común (paquete `tui/theme`): paleta Hiberus/Forge, iconos `◆` (imputado) `◇` (sin proyecto / pendiente), formato `es-ES`. Respetar `NO_COLOR` y terminales sin soporte (degradar a texto plano). Las microinteracciones (spinners, transiciones, confeti discreto al confirmar el día) nunca bloquean ni ralentizan comandos no interactivos.

## Daemon

Bucle cada 60 s (y al arrancar):
1. Para cada recolector detectado: `Collect(cursor)` → eventos. **Filtrar por canal** (D58): solo se encolan los `(tool, provider)` de la lista que publica el servidor (`GET /v1/ingest/channels`, cacheada); los demás se descartan y solo se cuenta cuántos por canal. La entrada exacta gana al comodín `*`. Si aún no tiene la lista (primer arranque sin red), **no lee**: espera a tenerla para no descartar nada por error.
2. Encolar en `queue` (SQLite local, tabla `outbox`, deduplicada por `eventId`).
3. Enviar lotes ≤ 500 (gzip) a `POST /v1/ingest/events`; borrar de la cola al recibir `accepted`; backoff exponencial (máx 15 min) si falla. Los `rejected` pasan a `dead_letter` con su motivo, se cuentan en el heartbeat y no bloquean la cola. **Offline-first**: la cola persiste entre reinicios.
4. Refrescar caché de contexto (`GET /v1/me/context`) para rutas activas recientes y gasto de hoy.
5. Heartbeat (`POST /v1/devices/heartbeat`): versión, recolectores, errores de parseo, **contadores de canales descartados** → visible en SPA (Ajustes › Dispositivos, `/admin/health`) y en `doctor`.

## Centro Forge en el equipo (`~/forge`, D65)

Todo lo de Forge en el equipo vive en una carpeta visible del home: `~/forge` (Windows `%USERPROFILE%\forge`; cada distro WSL tiene la suya). Es fija y no configurable.

```
~/forge/
├─ README.md            qué es cada carpeta (lo genera Forge; en español)
├─ projects/            carpetas de trabajo <client>/<project>/ (D62) — lo único que toca el usuario
├─ telemetry/           ficheros que los harnesses escriben para Forge
│  └─ vscode/copilot-chat.jsonl
├─ logs/                logs del daemon (rotación diaria, 7 días)
├─ state/               estado interno, no tocar: state.db, credentials, daemon.lock
└─ config.toml          configuración del CLI (p. ej. statusline previa encadenada)
```

- **Regla de crecimiento**: todo lo nuevo que Forge necesite guardar en el equipo va en una carpeta de primer nivel con nombre en inglés y su línea en `README.md`. Nada fuera de `~/forge` salvo los binarios y la config de los harnesses.
- **Binarios** en la ubicación estándar del SO (`~/.local/bin`; Windows `%LOCALAPPDATA%\Programs\forge`), no en `~/forge`: es lo que espera el antivirus para una app de usuario (D64) y lo que añade el PATH.
- `state.db`: `cursors`, `outbox`, `git_cache(path → repo, branch, ttl)`, `context_cache`, `dead_letter`, `settings`.
- **Token**: solo el daemon refresca el token (lock en `state/`), para evitar carreras si Keycloak rota el refresh token; los demás comandos usan el access token vigente y, si el daemon no corre, lo arrancan con `--ensure`.
- `forge uninstall` conserva `~/forge`; `--purge` lo borra salvo `projects/` (es trabajo del usuario y nunca se toca).

## Servicio sin administrador (D6, D14)

| SO | Mecanismo | Detalle |
|---|---|---|
| macOS | LaunchAgent de usuario | `~/Library/LaunchAgents/com.hiberus.forge.plist`, `RunAtLoad`, `KeepAlive`; `launchctl bootstrap gui/$UID` |
| Linux | `systemd --user` | `~/.config/systemd/user/forge.service`, `systemctl --user enable --now`; `loginctl enable-linger` **no** (requiere admin): el daemon corre mientras haya sesión |
| WSL2 | **Bajo demanda**: `forge daemon --ensure` desde `~/.profile`/`~/.bashrc`, desde `~/.vscode-server/server-env-setup` (VS Code Remote) y desde cualquier comando `forge`. El daemon **se detiene tras 30 min sin cambios** en las fuentes de los harnesses, para no mantener encendida la máquina virtual de WSL. Si la distro tiene systemd, igual: servicio de usuario con la misma salida por inactividad | Cada distro = dispositivo propio. Lo que pase con WSL apagado no existe (no hay uso) |
| Windows | Clave `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (valor `Forge`) → `forge-daemon.exe` | `forge-daemon.exe` (`-H=windowsgui`, sin consola) es un **supervisor** mínimo: lanza `forge.exe daemon` oculto y lo relanza si termina (espera 1 s → 5 min, exponencial). Segunda red: `--ensure` desde cualquier comando `forge`. Sin tareas programadas |

macOS: LaunchAgent con `KeepAlive` (launchd relanza si cae). Linux: `Restart=on-failure`.

`forge setup` instala; `forge doctor` verifica; `forge uninstall` deshace servicio y config de harnesses (con `--purge`, también `~/forge` salvo `projects/`).

## Actualización (`forge update`)

1. Descargar la versión nueva, verificar SHA-256.
2. macOS/Linux: sustituir el binario con `rename` atómico; reiniciar el servicio.
3. Windows (no se puede sobrescribir un `.exe` en uso, pero sí renombrarlo): `forge.exe` → `forge.exe.old`, nuevo → `forge.exe`; igual con `forge-daemon.exe`; pedir al supervisor que se reinicie (fichero de señal en `~/forge/state/`); los `.old` se borran en el siguiente arranque.
4. El daemon comprueba `minCliVersion` en cada heartbeat; si está por debajo, se actualiza solo.

## Configuración de harnesses (`harnesscfg`)

Siempre con **copia de seguridad** y cambios mínimos e idempotentes; `doctor` detecta si se revirtieron.

| Harness | Cambio |
|---|---|
| Claude Code | `~/.claude/settings.json` → `statusLine: {type: "command", command: "forge statusline"}`; si ya había una, se guarda en config Forge y se encadena (D33) |
| VS Code | settings de usuario: `github.copilot.chat.otel.*` (exportador a fichero en `~/forge/telemetry/vscode/copilot-chat.jsonl`, `captureContent=false`); **no** `chat.agentHost.otel.*` (D60, evita doble conteo); en WSL además `~/.vscode-server/server-env-setup` con `COPILOT_OTEL_*` y `forge daemon --ensure` (ver 04-acl). VS Code es de libre configuración (no hay políticas de IT): si algo se desconfigura, `doctor` lo detecta y `doctor --fix` lo repara |
| opencode v2 | Instalar plugin Forge (toast de contexto) en `~/.config/opencode/plugins/` |
| Copilot CLI | Nada (se lee `session-store.db`) |

## Instalación en un comando

```bash
curl -fsSL https://forge.devhi.com.es/install.sh | bash        # macOS, Linux, WSL
```
```powershell
irm https://forge.devhi.com.es/install.ps1 | iex               # Windows
```

El script (corto y legible, sin ofuscar): detecta SO/arch → descarga de `/downloads/<version>/…` → verifica SHA-256 → instala en `~/.local/bin` (o `%LOCALAPPDATA%\Programs\forge` + PATH de usuario en `HKCU\Environment` + entrada en "Aplicaciones instaladas") → ejecuta `forge setup`. Nada requiere admin ni firma de código (D64, ver 10 § Distribución sin firma).

## Distribución

GitHub Actions + GoReleaser en tag `cli-v*` → release en GitHub y **subida de los artefactos al servidor por SSH** (el mismo acceso que el despliegue del servidor), que los sirve en `/downloads`. No depende de la GitHub App y el repo puede ser privado. El servidor publica `latestCliVersion` y `minCliVersion`.
