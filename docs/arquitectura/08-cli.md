# 08 · CLI y daemon (`forge`)

Un único binario Go por SO/arquitectura (más `forge-daemon.exe` en Windows, ver abajo). Sin runtime, sin CGO (`modernc.org/sqlite`), compilado con GoReleaser: `darwin/{amd64,arm64}`, `linux/{amd64,arm64}`, `windows/amd64`.

## Comandos

| Comando | Qué hace | UX |
|---|---|---|
| `forge setup` | Asistente: login → detectar harnesses → activar telemetría/statusline/plugin → **carpetas de trabajo** (crear `~/forge/<client>/<project>/` de sus proyectos, D62) → clave Redmine (opcional) → instalar servicio → backfill del mes con resumen | Bubble Tea + Huh; pasos con ✓ animados, barra de progreso del backfill, resumen "N imputados solos / M sin proyecto" |
| `forge login` / `logout` | Device flow Keycloak (abre navegador, muestra código) y registro de dispositivo | Spinner + código grande |
| `forge status` | Estado del daemon, último envío, cola pendiente, consumo del mes por plan | Tarjetas Lip Gloss, barras de consumo |
| `forge timesheet [date]` | "Mi día" en TUI (D62): líneas por proyecto (horas, coste, tarea), "Sin proyecto" para asignar, confirmar y enviar horas. Sin fecha: el día pendiente más antiguo | Lista navegable, selector difuso de tarea/proyecto, atajos `↵ t c ?` |
| `forge folders` | Crear/ver las carpetas de trabajo de mis proyectos bajo la raíz (D62) | Multiselección |
| `forge assign [ruta]` | Asignar la carpeta actual (o la indicada) a un proyecto como regla personal (atajo de "siempre esta carpeta") | Selector difuso |
| `forge use <project> [--until]` / `forge use --clear` | Contexto activo (override, D5) | Selector difuso |
| `forge branch` | Buscar issue (GitHub) → crear y hacer checkout de rama vinculada `56-slug` (`gh issue develop` si `gh` está disponible; si no, API vía servidor) | Buscador con preview |
| `forge statusline` | Para Claude Code: lee JSON por stdin, ejecuta statusline previa si existía y añade segmento Forge (`◆ Cliente › Proyecto › #tarea · hoy X €`, `◇ sin proyecto · forge timesheet`, `◇ ayer sin confirmar · forge timesheet`) | < 50 ms, sin red (caché local) |
| `forge context [--json]` | Contexto resuelto de la carpeta actual + gasto de hoy + días sin confirmar (desde la caché del daemon). Lo usa el plugin de opencode para el toast | < 50 ms, sin red |
| `forge doctor` | Diagnóstico: servicio activo, conectividad, token, cada recolector (detectado, fuente legible, último evento), telemetría pisada por managed settings (D30), versión mínima | Checklist ✓/⚠/✗ con remedio sugerido |
| `forge update` | Auto-actualización desde `/downloads` | — |
| `forge resync --tool X --since DATE` | Reinicia el cursor de un recolector y vuelve a leer (corrección de recolector D56 o canal recién mapeado D58) | Barra de progreso |
| `forge daemon [--ensure]` | Proceso de fondo (lo lanza el servicio). `--ensure`: lo arranca en segundo plano si no corre (lockfile); usado en WSL sin systemd | — |
| `forge uninstall [--purge]` | Deshace la instalación: servicio, config de harnesses (restaura copias); `--purge` borra también datos locales | Confirmación |
| `forge debug fixtures --tool X` | Extrae muestras **anonimizadas** de fuentes locales para tests (sin contenido) | — |

Estilo visual común (paquete `tui/theme`): paleta Hiberus/Forge, iconos `◆` (imputado) `◇` (sin proyecto / pendiente), formato `es-ES`. Respetar `NO_COLOR` y terminales sin soporte (degradar a texto plano). Las microinteracciones (spinners, transiciones, confeti discreto al confirmar el día) nunca bloquean ni ralentizan comandos no interactivos.

## Daemon

Bucle cada 60 s (y al arrancar):
1. Para cada recolector detectado: `Collect(cursor)` → eventos. **Filtrar por canal** (D58): solo se encolan los `(tool, provider)` de la lista que publica el servidor (`GET /v1/ingest/channels`, cacheada); los demás se descartan y solo se cuenta cuántos por canal.
2. Encolar en `queue` (SQLite local, tabla `outbox`, deduplicada por `eventId`).
3. Enviar lotes ≤ 500 (gzip) a `POST /v1/ingest/events`; borrar de la cola al recibir `accepted`; backoff exponencial (máx 15 min) si falla. **Offline-first**: la cola persiste entre reinicios.
4. Refrescar caché de contexto (`GET /v1/me/context`) para rutas activas recientes y gasto de hoy.
5. Heartbeat (`POST /v1/devices/heartbeat`): versión, recolectores, errores de parseo, **contadores de canales descartados** → visible en SPA (Ajustes › Dispositivos, `/admin/health`) y en `doctor`.

Estado local (`state.db`): `cursors`, `outbox`, `git_cache(path → repo, branch, ttl)`, `context_cache`, `settings`.

Rutas de datos: macOS `~/Library/Application Support/forge`, Linux/WSL `${XDG_STATE_HOME:-~/.local/state}/forge`, Windows `%LOCALAPPDATA%\forge`.

## Servicio sin administrador (D6, D14)

| SO | Mecanismo | Detalle |
|---|---|---|
| macOS | LaunchAgent de usuario | `~/Library/LaunchAgents/com.hiberus.forge.plist`, `RunAtLoad`, `KeepAlive`; `launchctl bootstrap gui/$UID` |
| Linux | `systemd --user` | `~/.config/systemd/user/forge.service`, `systemctl --user enable --now`; `loginctl enable-linger` **no** (requiere admin): el daemon corre mientras haya sesión |
| WSL2 | `systemd --user` si la distro lo tiene habilitado; si no, **arranque perezoso**: snippet en `~/.profile` que ejecuta `forge daemon --ensure` (lanza en background si no corre, con lockfile) | Cada distro = dispositivo propio |
| Windows | Clave `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` → `forge-daemon.exe` | `forge-daemon.exe` compilado con `-H=windowsgui` (sin ventana de consola). Sin tareas programadas (pueden requerir admin) |

`forge setup` instala; `forge doctor` verifica; `forge uninstall` deshace todo (servicio, config de harnesses con restauración de copias, datos locales opcional).

## Configuración de harnesses (`harnesscfg`)

Siempre con **copia de seguridad** y cambios mínimos e idempotentes; `doctor` detecta si se revirtieron.

| Harness | Cambio |
|---|---|
| Claude Code | `~/.claude/settings.json` → `statusLine: {type: "command", command: "forge statusline"}`; si ya había una, se guarda en config Forge y se encadena (D33) |
| VS Code | settings de usuario: `github.copilot.chat.otel.*` (exportador a fichero, `captureContent=false`); **no** `chat.agentHost.otel.*` (D60, evita doble conteo); en WSL/SSH además `~/.vscode-server/server-env-setup` con `COPILOT_OTEL_*` (ver 04-acl) |
| opencode v2 | Instalar plugin Forge (toast de contexto) en `~/.config/opencode/plugins/` |
| Copilot CLI | Nada (se lee `session-store.db`) |

## Instalación en un comando

```bash
curl -fsSL https://forge.devhi.com.es/install.sh | bash        # macOS, Linux, WSL
```
```powershell
irm https://forge.devhi.com.es/install.ps1 | iex               # Windows
```

El script: detecta SO/arch → descarga de `/downloads/<version>/…` → verifica SHA-256 (checksums firmados en el release) → instala en `~/.local/bin` (o `%LOCALAPPDATA%\Programs\forge` + PATH de usuario en `HKCU\Environment`) → ejecuta `forge setup`. Nada requiere admin.

## Distribución

GitHub Actions + GoReleaser en tag `cli-v*` → release en GitHub; el servidor descarga los artefactos del release (token de la GitHub App) y los sirve en `/downloads` (el repo puede ser privado). El servidor publica `latestCliVersion` y `minCliVersion`.
