# F1 · Recolección

Resultado: `curl … | bash` / `irm … | iex` instala Forge; el daemon envía al servidor el consumo de Claude Code, opencode v2, Copilot CLI y Copilot VS Code (incluido backfill del mes).

## P1.1 · Núcleo CLI: login, cola e ingesta — M

**Objetivo:** el CLI se autentica, registra el dispositivo y envía eventos de forma fiable e idempotente.
**Lee:** `AGENTS.md`, `08-cli.md` (§ comandos login/status, daemon, rutas), `03-dominio.md` (§ contrato), `07-datos.md` (§ usage), `09-api-spa.md` (§ ingesta, dispositivos).
**Entregables:**
- CLI: `cobra` (o similar) + `forge login/logout/status`; device flow Keycloak; tokens en llavero (fallback fichero 0600).
- `internal/queue` (SQLite `outbox`, dedupe por `eventId`, lotes ≤ 500 gzip, backoff) e `internal/api`.
- Servidor módulo `usage`: `POST /v1/devices`, `POST /v1/devices/heartbeat`, `POST /v1/ingest/events` con upsert idempotente, `sessions`, `channel_mappings` (seed: `claude_code/*`→Claude Ent, `copilot_cli/*` y `copilot_vscode/*`→Copilot, `opencode/litellm`→LiteLLM, `opencode/github-copilot`→Copilot), cálculo de `period`.
- Encolado de jobs `attribution.resolve` y `valuation.value` (handlers vacíos por ahora).
**Aceptación:** test: enviar el mismo lote dos veces → `duplicated` = n la segunda; dispositivo revocado → 403; CLI sin red acumula en cola y envía al volver.
**Fuera de alcance:** recolectores reales (usar un recolector `fake` para tests).

## P1.2 · Recolectores Claude Code y opencode v2 — M

**Objetivo:** traducir sus fuentes locales a `UsageEvent v1`.
**Lee:** `AGENTS.md`, `04-acl.md` (§ principios, § Claude Code, § opencode v2), `08-cli.md` (§ `forge debug fixtures`).
**Entregables:**
- `internal/collect/collector.go` (interfaz + registro), `internal/gitctx` (repo canónico desde `origin`, rama, caché, normalización de rutas Windows/WSL/posix).
- `collect/claudecode`: JSONL con dedupe por `message.id`+`requestId` (última línea gana), cursor por fichero/offset.
- `collect/opencode`: inspección del esquema real de `opencode.db` v2 (y detección de v1), lectura solo lectura, cursor.
- `forge debug fixtures` y fixtures anonimizados en `testdata/` (≥ 2 versiones por herramienta si existen).
**Aceptación:** tests con fixtures: tokens exactos, `eventId` estable entre ejecuciones, rutas sin usuario, ningún campo de contenido leído (test que falla si el struct incluye `content`/`text`).
**Fuera de alcance:** Copilot, servicio de SO.

## P1.3 · Recolectores Copilot CLI y VS Code — M

**Objetivo:** cubrir Copilot en terminal y en VS Code.
**Lee:** `AGENTS.md`, `04-acl.md` (§ Copilot CLI, § Copilot en VS Code), `08-cli.md` (§ configuración de harnesses).
**Entregables:**
- **Spike de verificación (primero, ≤ 20 % de la sesión):** confirmar con instalaciones reales (a) columnas de `session-store.db`, (b) conversión `nano_aiu`→créditos contra github.com, (c) atributos de los spans OTEL de VS Code que identifican carpeta de trabajo, (d) comportamiento con VS Code Remote-WSL. Anotar resultados en `04-acl.md`.
- `collect/copilotcli` (SQLite solo lectura, tolerante a WAL).
- `collect/copilotvscode` (tail del fichero OTEL con rotación) + `harnesscfg/vscode` (edición JSONC con `hujson`, backup, idempotente).
**Aceptación:** tests con fixtures; editar settings dos veces no duplica claves y conserva comentarios.
**Fuera de alcance:** Kiro.

## P1.4 · Daemon, servicio por SO, instalador, setup y doctor — M

**Objetivo:** instalación en un comando y funcionamiento desatendido en macOS, Linux, WSL2 y Windows sin admin.
**Lee:** `AGENTS.md`, `08-cli.md` (§ daemon, servicio, instalación, distribución, comandos setup/doctor), `09-api-spa.md` (§ distribución).
**Entregables:**
- `forge daemon` (bucle 60 s, heartbeat), `internal/service` (LaunchAgent, systemd --user, arranque perezoso WSL, `HKCU\…\Run` + `forge-daemon.exe` windowsgui).
- `forge setup` (Bubble Tea/Huh): login → detección → activar config → raíz de trabajo → servicio → backfill desde día 1 del mes con progreso y resumen.
- `forge doctor`, `forge update`, `forge uninstall`.
- GoReleaser + workflow `cli-v*`; servidor: `/install.sh`, `/install.ps1`, `/downloads/*`, `/cli/versions`.
**Aceptación:** instalación limpia probada manualmente en macOS, Windows y WSL2 (checklist en `progreso.md`); `doctor` detecta servicio parado y telemetría de VS Code desactivada; reinicio de máquina → daemon vuelve a correr.
**Fuera de alcance:** statusline (F3), inbox (F3).
