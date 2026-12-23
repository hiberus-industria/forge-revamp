# F1 · Recolección

Resultado: `curl … | bash` / `irm … | iex` instala Forge sin admin; el daemon envía al servidor el consumo de Claude Code, opencode v2, Copilot CLI y Copilot en VS Code. Uso interno. La recogida de cada herramienta es F4 (`phase-4.md`).

## P1.1 · Monorepo, contratos y CI

**Objetivo:** esqueleto del repo con tooling y contratos compartidos.
**Lee:** `AGENTS.md`, `02-architecture.md` (estructura y reglas de dependencia), `03-domain.md` (contrato `UsageEvent v1`), `09-api-spa.md` (§ API REST (convenciones, ingesta y `/me`)), `grilling/decisions.md` (D109–D114).
**Entregables:**
- `Makefile` (`dev`, `test`, `lint`, `gen`), `.editorconfig`, `.gitignore`, workspaces pnpm (`server`, `web`), módulo Go `cli`.
- `contracts/usage-event.v1.schema.json` completo, con `initiator` y `effort` (D89), y ejemplos válidos e inválidos en `contracts/examples/`.
- Tipos generados: TS (Zod) y Go (`cli/internal/event`), con test de equivalencia contra los ejemplos.
- `event.ID(parts ...string)` en `cli/internal/event` con la serialización de D110 y vectores fijos en `contracts/fixtures/event-id.json` (incluido el caso `("a","bc")` ≠ `("ab","c")` y una parte con `\x1f` rechazada).
- `contracts/openapi.yaml` con `/healthz`, `/v1/me`, `/v1/ingest/events` (el resto se añade por paquete).
- CI GitHub Actions: lint + test de `server`, `web`, `cli`; validación de ejemplos contra el schema.
**Aceptación:** `make gen && make test` en verde; un ejemplo inválido hace fallar CI; un ejemplo válido con un campo desconocido pasa la validación del schema y la del Zod (D112).
**Fuera de alcance:** lógica de negocio, UI.

## P1.2 · Servidor base, autenticación y despliegue

**Objetivo:** API y worker desplegados en Hetzner, con Postgres, login Keycloak y alta de la persona en el primer acceso.
**Lee:** `AGENTS.md`, `02-architecture.md`, `07-data-model.md` (§ shared, § identity), `10-cross-cutting.md` (§ seguridad, § despliegue), `04-acl.md` (§ Keycloak).
**Decide al empezar** (auditoría, `python3 tools/doc-audit/show.py <id>`): F118 (la auditoría no cubre asignaciones manuales, reaperturas de día, claves, alias ni accesos de managers al detalle ajeno); F124 (migraciones al arrancar, solo hacia delante, sin estrategia de marcha atrás); F125 (copias de seguridad y restauración sin RPO/RTO ni procedimiento). Cada decisión se anota como nueva D en `decisions.md`.
**Entregables:**
- `server/src/shared/kernel` (`Result`, `Money`, IDs uuid v7, `Clock`, `Period`); `server/src/main/{api.ts,worker.ts}` con Hono y pg-boss; logs pino.
- Drizzle + migración inicial (esquemas por módulo, tablas de `identity` y de `shared` (`audit_log` y `sweep_runs`, con los puertos `audit.record` y `sweeps.record`), D116). La BD `forge` y su usuario se dan de alta con el procedimiento del área (D126); comprobar que el Postgres es ≥ 15.
- `deploy/keycloak/`: realm como código (clientes `forge-web`, `forge-cli` con device flow y `offline_access`, `forge-api`; roles `forge-user`/`forge-manager`) e instrucciones de importación.
- Middleware JWT (JWKS) → `identity` crea/actualiza `Person`. `GET /healthz`, `GET /v1/me`.
- `dependency-cruiser` con las reglas de dependencia en CI.
- Imagen Docker multi-stage y workflow que la publica en Harbor en tag `server-v*` (D126). El entorno local y el compose del servidor los da Aspire (P1.2b).
**Aceptación:** test de integración (Testcontainers): un JWT de prueba crea la persona y `GET /v1/me` la devuelve; sin token → 401; regla de dependencias violada → CI falla; `https://forge.devhi.com.es/healthz` responde tras desplegar.
**Fuera de alcance:** SPA (P2.1a), módulos de negocio.

## P1.2b · Aspire, OpenTelemetry y `Result`

**Objetivo:** Aspire orquesta el entorno local y genera los artefactos de despliegue; el servidor emite trazas, métricas y logs con OpenTelemetry; los fallos esperados son `Result` (D128–D130).
**Lee:** `AGENTS.md`, `decisions.md` (D128–D130), `02-architecture.md` (§ contenedores, § estilo), `10-cross-cutting.md` (§ observabilidad propia, § despliegue), `deploy/README.md`.
**Entregables:**
- `aspire.config.json` + `apphost/apphost.mts` (AppHost TypeScript, SDK 17): Postgres 15 y Keycloak con el realm `forge-dev` en local, `forge-api` y `forge-worker` con recarga, OTLP al dashboard; entorno Docker Compose `hetzner` con parámetros, labels de Traefik, redes externas y registro Harbor.
- `deploy/compose/` generado (`make publish`) y `make check-publish` en CI; `server-release` publica con `aspire do push`.
- `server/src/main/instrumentation.ts` (`startNodeSdk`, http, undici, pg, pino, runtime de Node; hooks ESM), span HTTP con `http.route`, pg-boss con propagación de contexto, `HEALTHCHECK` y `FORGE_VERSION` en la imagen.
- `Result` ampliado en `shared/kernel`; arranque (`loadEnv`, versión de Postgres, espera del esquema) y ACL de Keycloak sin excepciones para lo esperado.
**Aceptación:** `aspire run` deja todos los recursos sanos y `GET /v1/me` responde 200/401/403 con los usuarios de `forge-dev`; `aspire otel traces forge-api` muestra `GET /v1/me` con la llamada al JWKS y las consultas SQL en la misma traza, y los logs llevan su `traceId`; `aspire publish` es determinista y reproduce `deploy/compose/`; `aspire do push` publica `hiberus/forge/server:<tag>` en un registro; tests de `Result`, `loadEnv`, span por ruta y arranque del SDK.
**Fuera de alcance:** OpenTelemetry en el CLI (P1.3b1) y en la SPA (P2.1a); métricas de negocio (cada paquete las suyas).

## P1.3a · Ingesta en el servidor

**Objetivo:** el servidor registra dispositivos y acepta eventos de forma idempotente.
**Lee:** `AGENTS.md`, `03-domain.md` (§ contrato), `07-data-model.md` (§ shared, § identity, § usage, `pricing.subscriptions`), `09-api-spa.md` (§ API REST: ingesta, dispositivos), `06-valuation.md` (§ seed inicial de suscripciones).
**Entregables:**
- Módulo `identity` (dueño de `devices` y `device_status`, D116): `POST /v1/devices` (idempotente por `deviceId` guardado o `machine_hash`, D123), `POST /v1/devices/heartbeat` (guarda `device_status` con el estado de cada herramienta, D104; la respuesta lleva `minCliVersion` y una lista de peticiones de relectura, que rellena P2.4d), `GET /v1/me/devices`, `DELETE /v1/me/devices/{id}` (revoca).
- Módulo `usage`: `POST /v1/ingest/events` (upsert idempotente, corrección de medidas con un `parserRev` mayor en cualquier periodo, D56, D104, `deviceId` de la persona del token), `sessions`, cálculo de `period`.
- `pricing.subscriptions` mínima con su seed (D81; P2.1b completa el módulo) y `channel_mappings` (seed: `claude_code/*`→Claude Ent, `claude_code/github-copilot`→Copilot (D60), `copilot_cli/*` y `copilot_vscode/*`→Copilot, `opencode/litellm`→LiteLLM, `opencode/github-copilot`→Copilot; la entrada exacta gana al comodín), `GET /v1/ingest/channels` (D58).
- Sin trabajos de imputación ni valoración: llegan como barridos en P2.2 y P2.3b y procesan también lo ingerido aquí (D102).
**Aceptación:** tests (Testcontainers): mismo lote dos veces → `duplicated` = n; con `parserRev` mayor → `superseded` = n y solo cambian las medidas de D114; `parserRev` mayor con otro `occurredAt` → `immutable_changed`; `eventId` existente de otra persona → `conflict` sin tocar el original; `occurredAt` a 2 h vista → `clock`; dispositivo revocado o de otra persona → 403; registrar dos veces el mismo dispositivo (mismo `deviceId` o mismo `machine_hash`) devuelve el mismo id, y uno revocado crea otro (D123); `(claude_code, github-copilot)` resuelve Copilot y `(claude_code, anthropic)` Claude Ent.
**Fuera de alcance:** CLI.

## P1.3b1 · Núcleo CLI: centro `~/forge`, cola, API y `gitctx`

**Objetivo:** el CLI crea su centro en `~/forge`, encola eventos de forma fiable y los envía con el filtro por canal; resuelve repo y rama con `gitctx`. (P1.3b se dividió en dos al empezar, 2026-12-10.)
**Lee:** `AGENTS.md`, `08-cli.md` (§ daemon, § centro Forge, § errores y telemetría), `03-domain.md` (§ contrato), `04-acl.md` (§ Carpeta, repo y rama), `09-api-spa.md` (§ API REST: ingesta, dispositivos).
**Entregables:**
- CLI (`cobra`) con el esqueleto de comandos y `forge daemon` (bucle de 60 s).
- `internal/home`: estructura de `~/forge` (D65) y `README.md` generado.
- `internal/queue` (SQLite `outbox`, dedupe por `eventId`, lotes ≤ 500 gzip, backoff, `dead_letter`) e `internal/api` (ingesta, canales, heartbeat, registro de dispositivo) sobre una fuente de token abstracta.
- `internal/gitctx`: repo canónico desde `origin` (alias SSH resueltos con `ssh -G`, D66), `branchAt(repo, t)` desde el reflog (D66), normalización de rutas Windows/WSL/posix (relativas al home).
- Filtro por canal antes de encolar (sin lista de canales no se lee nada) + contadores de descartados en el heartbeat (D58).
- Errores Go según D128 y OpenTelemetry Go (`autoexport`, `otelslog`) según `08-cli.md` § Errores y telemetría propia (D130): solo exporta con `OTEL_EXPORTER_OTLP_ENDPOINT`.
**Aceptación:** tests: sin red acumula y envía al volver; canal no mapeado no se envía y aparece en el contador; sin lista de canales no se descarta nada; un `rejected` va a `dead_letter` y no bloquea la cola; `branchAt` con un reflog de fixture devuelve la rama correcta antes y después de un checkout; `git@github-alias:org/repo` → `github.com/org/repo`.
**Fuera de alcance:** login y credenciales (P1.3b2), recogida del uso (F4), servicio de SO.

## P1.3b2 · Login, credenciales y `forge status`

**Objetivo:** el CLI se autentica, guarda sus credenciales, registra el dispositivo y el daemon envía con un token que solo él refresca.
**Lee:** `AGENTS.md`, `08-cli.md` (§ comandos login/status, § daemon, § centro Forge), `04-acl.md` (§ ACL de Keycloak), `09-api-spa.md` (§ API REST: dispositivos).
**Entregables:**
- Servidor: `GET /v1/cli/config` público con `{issuer, clientId}` de Keycloak, para que el CLI solo necesite la URL del servidor (por defecto la de producción; `FORGE_SERVER_URL` o `config.toml` la cambian). El issuer de producción no va en el repo.
- `forge login/logout/status` con Bubble Tea y Lip Gloss (spinner, código grande, tarjetas; paquete `tui/theme`, respeta `NO_COLOR`); device flow Keycloak y registro idempotente del dispositivo (D123, `machine_hash`).
- Credenciales en `~/forge/state/` (DPAPI en Windows, `0600` en macOS/Linux, D64); solo el daemon refresca el token (lock).
- 401 sin refresco o 403 de dispositivo revocado → el daemon para el envío y `forge status` lo muestra.
- El daemon entra en el AppHost como recurso de desarrollo apuntando a la API local.
**Aceptación:** prueba de extremo a extremo con `aspire run` (login, registro, envío y heartbeat contra la API local); tests: device flow contra un Keycloak de prueba; credenciales ilegibles para otro usuario (`0600`) y cifradas en Windows; dos procesos no refrescan a la vez; `invalid_grant` para el envío sin perder la cola.
**Fuera de alcance:** `forge setup` y el resto de la TUI (P1.7), servicio de SO.

## P1.4a, P1.4b, P1.4c y P1.5 · Uso de cada herramienta

**Objetivo:** que el uso de Claude Code (P1.4b), opencode (P1.4c) y Copilot en la terminal y en VS Code (P1.5) llegue como `UsageEvent v1`, con `forge resync` y el estado de cada herramienta (P1.4a).
**Diseño y plan:** `12-telemetry.md`, `04-acl.md` § ACL de harnesses y F4 (`phase-4.md`, P4.1a a P4.3).

## P1.6a · Daemon y servicio en los cuatro SO

**Objetivo:** funcionamiento desatendido y autorrecuperable en macOS, Linux, WSL2 y Windows, sin admin.
**Lee:** `AGENTS.md`, `08-cli.md` (§ daemon, § servicio sin administrador).
**Entregables:**
- `forge daemon` con logs en `~/forge/logs/` (rotación diaria, 7 días) y lockfile en `~/forge/state/` (un solo daemon por centro); `forge daemon --ensure`.
- `internal/service`: LaunchAgent (`KeepAlive`), `systemd --user` (`Restart=on-failure`), WSL (systemd o arranque desde el shell), Windows (`HKCU\…\Run` → guardián `forge-daemon.exe`). Comando oculto `forge service install|uninstall|status`.
- `--ensure` desde cualquier comando `forge` (incluida la statusline) como segunda red.
**Aceptación:** matar el proceso del daemon → vuelve en < 1 min (Windows y macOS); en WSL sin systemd, abrir un terminal arranca el daemon; una petición de relectura en la respuesta del heartbeat se ejecuta una sola vez y se confirma.
**Fuera de alcance:** `forge update`, auto-actualización y `forge uninstall` (P1.6b); instalador y setup (P1.7).

## P1.6b · Actualización y desinstalación

**Objetivo:** cambiar de versión y quitar Forge sin perder datos ni dejar restos.
**Lee:** `AGENTS.md`, `08-cli.md` (§ actualización, § servicio sin administrador, § configuración de harnesses).
**Entregables:**
- `forge update` (sustitución por renombrado en Windows, señal de reinicio al daemon y al guardián, borrado de los `.old` al arrancar).
- Auto-actualización del daemon cuando el heartbeat trae un `minCliVersion` mayor, también antes de ejecutar una relectura que pide un CLI más nuevo.
- `forge uninstall [--purge]`: servicio, binarios y config de harnesses (quita solo lo que puso Forge; las copias de seguridad se quedan), conserva `~/forge` salvo `--purge`.
**Aceptación:** `forge update` contra un servidor de descargas falso (`httptest`) con el daemon corriendo en Windows termina sin errores y el daemon queda en la versión nueva (la prueba con releases reales va en P1.7).
**Fuera de alcance:** instalador, setup y servidor de descargas (P1.7).

## P1.7a · Setup y doctor

**Objetivo:** dejar Forge listo y verificable en un equipo con un solo comando, y que el servidor sepa cuándo un equipo falla.
**Lee:** `AGENTS.md`, `08-cli.md` (§ Comandos: setup y doctor), `04-acl.md` (§ opencode v2, configuración de LiteLLM).
**Decidido al empezar** (2026-12-10, con el usuario): P1.7 se divide en P1.7a y P1.7b; el instalador solo verifica el SHA-256 (D132); `doctor` en el heartbeat con identificador, nivel y código (D133).
**Entregables:**
- `forge setup` (Bubble Tea/Huh): login (si hace falta) → crear `~/forge` → detección → confirmar y activar la configuración de los harnesses → servicio → resumen de lo activado y de qué herramientas hay que reiniciar.
- El daemon ejecuta las comprobaciones de `doctor` cada hora y envía sus fallos en el heartbeat (`device_status.doctor`, D133); `forge doctor --fix` reaplica la configuración de los harnesses y el servicio.
- `forge doctor` con las comprobaciones de `08-cli.md` (incluidos el aviso de workspaces `ssh-remote`, D76, y los modelos de LiteLLM sin precio en la configuración de opencode, D101; el estado de cada herramienta, D104).
**Aceptación:** `doctor` detecta servicio parado (y el fallo llega a `device_status.doctor` en el siguiente heartbeat; `doctor --fix` lo corrige si es de configuración), telemetría de una herramienta sin configurar y llamadas que faltan (tests).
**Fuera de alcance:** releases, instaladores y servidor de descargas (P1.7b); statusline de Claude Code y plugin de opencode (P2.5), y por tanto quitarlos en `forge uninstall`.

## P1.7b · Releases e instalador

**Objetivo:** instalación en un comando y releases firmadas servidas desde el dominio Forge.
**Lee:** `AGENTS.md`, `08-cli.md` (§ instalación, § distribución, § actualización), `10-cross-cutting.md` (§ distribución sin firma), `09-api-spa.md` (§ API REST: distribución).
**Decidido** (2026-12-10, con el usuario): el servidor hace de proxy de la GitHub Release y verifica firma y SHA-256 antes de cachear (D134); el instalador solo verifica el SHA-256 (D132). Cada decisión nueva se anota como D en `decisions.md`.
**Entregables:**
- GoReleaser + workflow `cli-v*` (binarios con recurso de versión en Windows, sin empaquetadores tipo UPX, D64; archivos y `checksums.txt` con el nombre de 08 § Actualización, firmado con `FORGE_RELEASE_SIGNING_KEY`, D131; `-X main.version` sin «v») que publica los artefactos en la GitHub Release; servidor (proxy de la release con verificación, D134, declarando en el AppHost la clave pública y lo que haga falta): `/install.sh`, `/install.ps1`, `/downloads/*`, `GET /v1/cli/versions` (`{latest, min}`).
- `install.sh`/`install.ps1` (verifican el SHA-256, D132) que terminan en `forge setup` (con `</dev/tty` bajo `curl | bash`).
- `forge uninstall` quita también lo que añade el instalador (PATH de usuario y entrada de «Aplicaciones instaladas» en Windows).
**Aceptación:** instalación limpia en macOS, Windows, WSL2 y Linux **en equipos de Hiberus con Defender/antivirus activo** (checklist en `progress.md`), `forge update` con releases reales en Windows, `doctor` en verde tras instalar; reinicio de máquina → daemon vuelve a correr.
**Fuera de alcance:** statusline (P2.5).
