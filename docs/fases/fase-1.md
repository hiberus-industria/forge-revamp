# F1 · Recolección

Resultado: `curl … | bash` / `irm … | iex` instala Forge; el daemon envía al servidor el consumo de Claude Code, opencode v2, Copilot CLI y Copilot VS Code (incluido backfill del mes).

## P1.1 · Núcleo CLI: login, cola e ingesta — M

**Objetivo:** el CLI se autentica, registra el dispositivo y envía eventos de forma fiable e idempotente.
**Lee:** `AGENTS.md`, `08-cli.md` (§ comandos login/status, daemon, rutas), `03-dominio.md` (§ contrato), `07-datos.md` (§ usage), `09-api-spa.md` (§ ingesta, dispositivos).
**Entregables:**
- CLI: `cobra` (o similar) + `forge login/logout/status`; device flow Keycloak; tokens en llavero (fallback fichero 0600).
- `internal/queue` (SQLite `outbox`, dedupe por `eventId`, lotes ≤ 500 gzip, backoff) e `internal/api`.
- Servidor módulo `usage`: `POST /v1/devices`, `POST /v1/devices/heartbeat`, `POST /v1/ingest/events` con upsert idempotente, `sessions`, `channel_mappings` (seed: `claude_code/*`→Claude Ent, `claude_code/github-copilot`→Copilot (agente Claude de VS Code, D60), `copilot_cli/*` y `copilot_vscode/*`→Copilot, `opencode/litellm`→LiteLLM, `opencode/github-copilot`→Copilot), cálculo de `period`. `GET /v1/ingest/channels` (canales que paga Hiberus, D58); sustitución por `parserRev` mayor en periodo abierto (D56, respuesta `superseded`).
- CLI: filtro por canal antes de encolar + contadores de descartados en el heartbeat (D58).
- Encolado de jobs `attribution.resolve` y `valuation.value` (handlers vacíos por ahora).
**Aceptación:** test: enviar el mismo lote dos veces → `duplicated` = n la segunda; mismo lote con `parserRev` mayor → `superseded` = n; dispositivo revocado → 403; CLI sin red acumula en cola y envía al volver; un canal no mapeado no se envía y aparece en el contador.
**Fuera de alcance:** recolectores reales (usar un recolector `fake` para tests).

## P1.2 · Recolectores Claude Code y opencode v2 — M

**Objetivo:** traducir sus fuentes locales a `UsageEvent v1`.
**Lee:** `AGENTS.md`, `04-acl.md` (§ principios, § Claude Code, § opencode v2, § Doble conteo), `08-cli.md` (§ `forge debug fixtures`).
**Entregables:**
- `internal/collect/collector.go` (interfaz + registro), `internal/gitctx` (repo canónico desde `origin`, rama, caché, normalización de rutas Windows/WSL/posix y prefijo `@forge/` bajo la raíz de trabajo, D62).
- `collect/claudecode` (D57): JSONL de sesión **y** `subagents/agent-*.jsonl`; `eventId` por `message.id` sin `sessionId`; descartar `<synthetic>`; `speed`; `entrypoint = sdk-ts` sin `requestId` → `provider.raw = github-copilot`, con `requestId` → `anthropic` (D60); cursor por fichero/offset hasta el último `\n`.
- `forge resync --tool X --since` (D56).
- `collect/opencode`: según esquema verificado en `04-acl.md` (v2 + v1 solo-lectura, completitud, cursor `time_created` con ventana 24 h, regla de rama ≤ 15 min, glob `opencode*.db`).
- `forge debug fixtures` y fixtures anonimizados en `testdata/` (≥ 2 versiones por herramienta si existen).
**Aceptación:** tests con fixtures: tokens exactos, `eventId` estable entre ejecuciones, la misma respuesta copiada en dos transcripts genera un solo `eventId`, una última línea sin `\n` no se procesa, rutas sin usuario, ningún campo de contenido leído (test que falla si el struct incluye `content`/`text`).
**Fuera de alcance:** Copilot, servicio de SO.

## P1.3 · Recolectores Copilot CLI y VS Code — M

**Objetivo:** cubrir Copilot en terminal y en VS Code.
**Lee:** `AGENTS.md`, `04-acl.md` (§ Copilot CLI, § Copilot en VS Code, § Doble conteo), `08-cli.md` (§ configuración de harnesses).
**Entregables:**
- **Comprobación con ficheros reales (primero, ≤ 15 % de la sesión):** las verificaciones pendientes de § Copilot en VS Code y § Doble conteo de `04-acl.md`. Copilot CLI ya está verificado.
- `collect/copilotcli` (SQLite solo lectura, tolerante a WAL).
- `collect/copilotvscode` (tail del fichero OTEL con rotación, solo spans `chat *` (ignorar logs y métricas, que repiten tokens), descartar llamadas con nano AIU = 0, repo desde la carpeta del workspace, **descarte de spans de Copilot CLI** según § Doble conteo de `04-acl.md` (D60), unión `chat`↔`invoke_agent` por trace, fallback `workspaceStorage`) + `harnesscfg/vscode` (solo pipeline del extension host en settings JSONC con `hujson`, backup, idempotente; `server-env-setup` en WSL/SSH).
**Aceptación:** tests con fixtures; editar settings dos veces no duplica claves y conserva comentarios; una sesión Copilot CLI lanzada desde VS Code se cuenta una sola vez (fixture con la misma llamada en `session-store.db` y en el fichero OTEL).
**Fuera de alcance:** Kiro.

## P1.4 · Daemon, servicio por SO, instalador, setup y doctor — M

**Objetivo:** instalación en un comando y funcionamiento desatendido en macOS, Linux, WSL2 y Windows sin admin.
**Lee:** `AGENTS.md`, `08-cli.md` (§ daemon, servicio, instalación, distribución, comandos setup/doctor), `09-api-spa.md` (§ distribución).
**Entregables:**
- `forge daemon` (bucle 60 s, heartbeat), `internal/service` (LaunchAgent, systemd --user, arranque perezoso WSL, `HKCU\…\Run` + `forge-daemon.exe` windowsgui).
- `forge setup` (Bubble Tea/Huh): login → detección → activar config → carpetas de trabajo (raíz + crear `<client>/<project>/` elegidos del catálogo, D62) → servicio → backfill desde día 1 del mes con progreso y resumen.
- `forge doctor`, `forge update`, `forge uninstall`.
- GoReleaser + workflow `cli-v*`; servidor: `/install.sh`, `/install.ps1`, `/downloads/*`, `/cli/versions`.
**Aceptación:** instalación limpia probada manualmente en macOS, Windows y WSL2 (checklist en `progreso.md`); `doctor` detecta servicio parado y telemetría de VS Code desactivada; reinicio de máquina → daemon vuelve a correr.
**Fuera de alcance:** statusline (F3), "Mi día" (F3).
