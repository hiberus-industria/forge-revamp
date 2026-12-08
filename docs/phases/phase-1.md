# F1 · Recolección

Resultado: `curl … | bash` / `irm … | iex` instala Forge sin admin; el daemon envía al servidor el consumo de Claude Code, opencode v2, Copilot CLI y Copilot VS Code (incluido backfill del mes). Uso interno.

## P1.1 · Monorepo, contratos y CI

**Objetivo:** esqueleto del repo con tooling y contratos compartidos.
**Lee:** `AGENTS.md`, `02-architecture.md` (estructura y reglas de dependencia), `03-domain.md` (contrato `UsageEvent v1`).
**Entregables:**
- `Makefile` (`dev`, `test`, `lint`, `gen`), `.editorconfig`, `.gitignore`, workspaces pnpm (`server`, `web`), módulo Go `cli`.
- `contracts/usage-event.v1.schema.json` completo, con `initiator` y `effort` (D89), y ejemplos válidos e inválidos en `contracts/examples/`.
- Tipos generados: TS (Zod) y Go (`cli/internal/event`), con test de equivalencia contra los ejemplos.
- `contracts/openapi.yaml` con `/healthz`, `/v1/me`, `/v1/ingest/events` (el resto se añade por paquete).
- CI GitHub Actions: lint + test de `server`, `web`, `cli`; validación de ejemplos contra el schema.
**Aceptación:** `make gen && make test` en verde; un ejemplo inválido hace fallar CI.
**Fuera de alcance:** lógica de negocio, UI.

## P1.2 · Servidor base, autenticación y despliegue

**Objetivo:** API y worker desplegados en Hetzner, con Postgres, login Keycloak y alta de la persona en el primer acceso.
**Lee:** `AGENTS.md`, `02-architecture.md`, `07-data-model.md` (§ identity), `10-cross-cutting.md` (§ seguridad, § despliegue), `04-acl.md` (§ Keycloak).
**Entregables:**
- `server/src/shared/kernel` (`Result`, `Money`, IDs uuid v7, `Clock`, `Period`); `server/src/main/{api.ts,worker.ts}` con Hono y pg-boss; logs pino.
- Drizzle + migración inicial (esquemas por módulo, tablas de `identity`). `deploy/db/create.sql` (BD `forge` + usuario); comprobar que el Postgres es ≥ 15 (si no, actualizarlo: lo gestionamos nosotros).
- `deploy/keycloak/`: realm como código (clientes `forge-web`, `forge-cli` con device flow y `offline_access`, `forge-api`; roles `forge-user`/`forge-manager`) e instrucciones de importación.
- Middleware JWT (JWKS) → `identity` crea/actualiza `Person`. `GET /healthz`, `GET /v1/me`, `PATCH /v1/me`.
- `dependency-cruiser` con las reglas de dependencia en CI.
- `docker-compose.dev.yml` (Postgres + Keycloak con el realm importado); imagen Docker multi-stage, `deploy/docker-compose.yml`, workflow de despliegue por SSH en tag `server-v*`.
**Aceptación:** test de integración (Testcontainers): un JWT de prueba crea la persona y `GET /v1/me` la devuelve; sin token → 401; regla de dependencias violada → CI falla; `https://forge.devhi.com.es/healthz` responde tras desplegar.
**Fuera de alcance:** SPA (P2.1), módulos de negocio.

## P1.3a · Ingesta en el servidor

**Objetivo:** el servidor registra dispositivos y acepta eventos de forma idempotente.
**Lee:** `AGENTS.md`, `03-domain.md` (§ contrato), `07-data-model.md` (§ identity, § usage, `pricing.subscriptions`), `09-api-spa.md` (§ ingesta, dispositivos), `06-valuation.md` (§ seed inicial de suscripciones).
**Entregables:**
- Módulo `usage`: `POST /v1/devices`, `POST /v1/devices/heartbeat` (guarda `device_status`), `POST /v1/ingest/events` (upsert idempotente, sustitución por `parserRev` mayor en periodo abierto D56, `deviceId` de la persona del token), `sessions`, cálculo de `period`.
- `pricing.subscriptions` mínima con su seed (D81; P2.1 completa el módulo) y `channel_mappings` (seed: `claude_code/*`→Claude Ent, `claude_code/github-copilot`→Copilot (D60), `copilot_cli/*` y `copilot_vscode/*`→Copilot, `opencode/litellm`→LiteLLM, `opencode/github-copilot`→Copilot; la entrada exacta gana al comodín), `GET /v1/ingest/channels` (D58).
- Jobs `attribution.resolve` y `valuation.value` encolados (handlers vacíos).
**Aceptación:** tests (Testcontainers): mismo lote dos veces → `duplicated` = n; con `parserRev` mayor → `superseded` = n; dispositivo revocado o de otra persona → 403; `(claude_code, github-copilot)` resuelve Copilot y `(claude_code, anthropic)` Claude Ent.
**Fuera de alcance:** CLI.

## P1.3b · Núcleo CLI y centro `~/forge`

**Objetivo:** el CLI se autentica, crea su centro en `~/forge`, registra el dispositivo y envía eventos de forma fiable.
**Lee:** `AGENTS.md`, `08-cli.md` (§ comandos login/status, § daemon, § centro Forge), `03-domain.md` (§ contrato), `04-acl.md` (§ ACL de harnesses: introducción y `gitctx`), `09-api-spa.md` (§ ingesta, dispositivos).
**Entregables:**
- CLI (`cobra`): `forge login/logout/status`; device flow Keycloak; credenciales en `~/forge/state/` (DPAPI en Windows, `0600` en macOS/Linux, D64); solo el daemon refresca el token (lock).
- `internal/home`: estructura de `~/forge` (D65) y `README.md` generado.
- `internal/queue` (SQLite `outbox`, dedupe por `eventId`, lotes ≤ 500 gzip, backoff, `dead_letter`) e `internal/api`.
- `internal/gitctx`: repo canónico desde `origin` (alias SSH resueltos con `ssh -G`, D66), `branchAt(repo, t)` desde el reflog (D66), normalización de rutas Windows/WSL/posix (relativas al home).
- Filtro por canal antes de encolar (sin lista de canales no se lee nada) + contadores de descartados en el heartbeat (D58).
**Aceptación:** tests: sin red acumula y envía al volver; canal no mapeado no se envía y aparece en el contador; sin lista de canales no se descarta nada; un `rejected` va a `dead_letter` y no bloquea la cola; `branchAt` con un reflog de fixture devuelve la rama correcta antes y después de un checkout; `git@github-alias:org/repo` → `github.com/org/repo`.
**Fuera de alcance:** recolectores reales (usar un recolector `fake`), servicio de SO.

## P1.4 · Recolectores Claude Code y opencode v2

**Objetivo:** traducir sus fuentes locales a `UsageEvent v1`.
**Lee:** `AGENTS.md`, `03-domain.md` (§ contrato), `04-acl.md` (§ principios, § Claude Code, § opencode v2, § Doble conteo), `08-cli.md` (§ `forge debug fixtures`).
**Entregables:**
- `internal/collect/collector.go` (interfaz + registro).
- `collect/claudecode` (D57): JSONL de sesión **y** `subagents/agent-*.jsonl`; `eventId` por `message.id`, siempre sin `sessionId` (sin `message.id` → descartar y contar); descartar `<synthetic>`; `speed`; `entrypoint = sdk-ts` sin `requestId` → `provider.raw = github-copilot`, con `requestId` → `anthropic` (D60); cursor por fichero/offset hasta el último `\n`.
- `collect/opencode`: según esquema verificado en `04-acl.md` (v2 + v1 solo-lectura, completitud, cursor `time_created` con ventana 24 h, rama con `branchAt`, glob `opencode*.db`; coste tal cual, con `github-copilot` además créditos = coste × 100 — verificar con datos reales).
- `initiator` y `effort` en ambos (D89, reglas en `04-acl.md`). Claude Code: lista blanca de líneas y campos (principio 7); al empezar, comprobar con los `compact_boundary` locales si la llamada de compactación aparece como línea `assistant` y anotarlo en `progress.md`.
- `forge resync --tool X --since` (D56); `forge debug fixtures` y fixtures anonimizados en `testdata/`.
**Aceptación:** tests con fixtures: tokens exactos, `initiator` correcto (primera llamada tras un mensaje humano = `user`, subagente, compactación de opencode), una línea `api-request` o un `attachment` no se leen, `eventId` estable entre ejecuciones, la misma respuesta en dos transcripts genera un solo `eventId`, una última línea sin `\n` no se procesa, rutas sin usuario, ningún campo de contenido leído (test que falla si el struct incluye `content`/`text`).
**Fuera de alcance:** Copilot, servicio de SO.

## P1.5 · Recolectores Copilot CLI y VS Code

**Objetivo:** cubrir Copilot en terminal y en VS Code.
**Lee:** `AGENTS.md`, `03-domain.md` (§ contrato), `04-acl.md` (§ Copilot CLI, § Copilot en VS Code, § Doble conteo), `08-cli.md` (§ centro Forge, § configuración de harnesses).
**Entregables:**
- **Primero (≤ 15 % de la sesión), comprobaciones con ficheros reales** pendientes en `04-acl.md`: (c) `server-env-setup` en Remote-WSL, (d) caché en `input_tokens`, (e) carpeta desde el `workspaceStorage` de Windows en WSL, truncado del fichero OTEL en Windows con VS Code abierto, sesión *native* con `requestId`.
- `collect/copilotcli` (SQLite solo lectura, tolerante a WAL, columnas por nombre (esquema 10); rama con `branchAt`, fallback `sessions.branch`; descarta filas con nano AIU = 0; reinicia el cursor si la BD se recrea; `initiator` y `effort` de sus columnas, D89).
- `collect/copilotvscode`: lee `~/forge/telemetry/vscode/copilot-chat.jsonl` (solo spans `chat *`; ignorar logs y métricas), descarta nano AIU = 0, repo desde la carpeta del workspace, unión `chat`↔`invoke_agent` por trace, `initiator` y `effort` (D89; lista blanca de atributos, principio 7), descarte de spans de NES sin coste, **truncado** tras consumirlo (D65); `harnesscfg/vscode` (solo pipeline del extension host, `hujson`, backup, idempotente; `server-env-setup` en WSL).
**Aceptación:** tests con fixtures; editar settings dos veces no duplica claves y conserva comentarios; una sesión Copilot CLI lanzada desde VS Code se cuenta una sola vez; el truncado no pierde líneas escritas durante la lectura (test con escritor concurrente).
**Fuera de alcance:** Kiro.

## P1.6 · Daemon y servicio en los cuatro SO

**Objetivo:** funcionamiento desatendido y autorrecuperable en macOS, Linux, WSL2 y Windows, sin admin.
**Lee:** `AGENTS.md`, `08-cli.md` (§ daemon, § servicio sin administrador, § actualización).
**Entregables:**
- `forge daemon` (bucle 60 s, heartbeat, logs en `~/forge/logs/` rotados), `forge daemon --ensure` (lockfile en `~/forge/state/`).
- `internal/service`: LaunchAgent (`KeepAlive`), `systemd --user` (`Restart=on-failure`), WSL (systemd o arranque bajo demanda + salida por inactividad), Windows (`HKCU\…\Run` → supervisor `forge-daemon.exe`).
- `--ensure` desde cualquier comando `forge` (incluida la statusline) como segunda red.
- `forge update` (sustitución por renombrado en Windows) y `forge uninstall [--purge]`.
**Aceptación:** matar el proceso del daemon → vuelve en < 1 min (Windows y macOS); `forge update` con el daemon corriendo en Windows termina sin errores y el daemon queda en la versión nueva; en WSL sin systemd, abrir un terminal o VS Code Remote arranca el daemon y tras 30 min sin actividad se detiene.
**Fuera de alcance:** instalador y setup (P1.7).

## P1.7 · Instalador, setup, doctor y releases

**Objetivo:** instalación en un comando, guiada y verificable.
**Lee:** `AGENTS.md`, `08-cli.md` (§ comandos setup/doctor, § instalación, § distribución), `10-cross-cutting.md` (§ distribución sin firma), `09-api-spa.md` (§ distribución).
**Entregables:**
- `forge setup` (Bubble Tea/Huh): login → crear `~/forge` → detección → activar config de harnesses → servicio → backfill desde día 1 del mes con progreso y resumen.
- `forge doctor` con las comprobaciones de `08-cli.md` (incluidas las de VS Code, D30, y el aviso de workspaces `ssh-remote`, D76).
- GoReleaser + workflow `cli-v*` (binarios con recurso de versión en Windows, sin empaquetadores tipo UPX, D64) que sube los artefactos al servidor por SSH (sin GitHub App); servidor: `/install.sh`, `/install.ps1`, `/downloads/*`, `/cli/versions`.
**Aceptación:** instalación limpia en macOS, Windows, WSL2 y Linux **en equipos de Hiberus con Defender/antivirus activo** (checklist en `progress.md`); `doctor` detecta servicio parado y telemetría de VS Code desactivada; reinicio de máquina → daemon vuelve a correr.
**Fuera de alcance:** statusline (P2.5).
