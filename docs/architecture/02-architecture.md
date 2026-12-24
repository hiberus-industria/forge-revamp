# 02 · Arquitectura

## Vista de contexto

```
                 ┌──────────── Máquina de cada persona (N por persona) ────────────┐
                 │  Claude Code   opencode v2   Codex   VS Code      Copilot CLI    │
                 │       └─────────────┴──────────┴────────┘ OTLP         │ fichero │
                 │                          receptor → diario ◄───────────┘         │
                 │                   forge daemon (Go, user-space)                  │
                 │        traductores = ACL de harnesses → UsageEvent v1            │
                 │        cola local (SQLite) · caché de contexto · statusline      │
                 └──────────────────────────────┬───────────────────────────────────┘
                                                │ HTTPS (JWT Keycloak, device flow)
┌────────────────────────── Servidor Hetzner (Docker) ─────────────────────────────┐
│  forge-api (Hono/Node) ──────── cola pg-boss ──────── forge-worker (jobs)        │
│        │  sirve SPA estática + /install.sh + /downloads                          │
└──────┬───────────────────┬───────────────────┬──────────────────┬────────────────┘
       │ REST (clave       │ GitHub App        │ models.dev        │ BCE (tipos
       │ personal)         │ (webhooks+API)    │ api.json          │ de cambio)
    Redmine             GitHub            precios modelos      USD→EUR
```

PostgreSQL (los datos y la cola) y Keycloak (OIDC) ya existen en la infraestructura del área: el servidor de Forge los alcanza por DNS (D126).

## Contenedores

| Contenedor | Tecnología | Responsabilidad |
|---|---|---|
| `forge` CLI + daemon | Go 1.26+, Bubble Tea/Lip Gloss/Huh, `modernc.org/sqlite` (sin CGO) | Recibir la telemetría de las herramientas, traducirla al contrato, encolar y enviar; setup, doctor, statusline, resumen de «Horas» |
| `forge-api` | Node 22 + TypeScript, Hono, Zod, Drizzle ORM | API REST, webhooks GitHub, servir SPA e instaladores |
| `forge-worker` | Mismo código que la API, otro entrypoint; pg-boss | Jobs: recálculo de imputación, valoración, snapshots de precios/FX, sync Redmine/GitHub, envío de horas, comentarios PR, refresco de vistas |
| `web` | React 19 + Vite, TanStack Router/Query, shadcn/ui | SPA |
| PostgreSQL | Existente en Hetzner (base de datos `forge`) | Persistencia + cola de jobs |
| Keycloak | Existente | Identidad: SPA (PKCE), CLI (device flow), API (JWT/JWKS) |
| Backend de observabilidad | Existente (Grafana/Loki/Tempo/Prometheus), a través del agente OTLP local del servidor (D126) | Recibe trazas, métricas y logs OTLP de `forge-api` y `forge-worker` (D130); nunca la telemetría de las herramientas |

**Orquestación (D129).** El AppHost de Aspire (`apphost/apphost.mts`, TypeScript) describe estos contenedores y sus dependencias. En local (`aspire run`) Postgres y Keycloak son contenedores y el dashboard de Aspire recibe la telemetría; para el servidor (`aspire publish`) lo existente entra como parámetros y se genera `deploy/compose/`.

## Estructura del repositorio (monorepo)

Lo principal; no lista todos los paquetes internos.

```
forge/
├─ aspire.config.json                 # AppHost, versión del SDK de Aspire y sus integraciones
├─ apphost/apphost.mts                # AppHost de Aspire: local (run), compose (publish), imagen (push)
├─ contracts/
│  ├─ usage-event.v1.schema.json     # contrato canónico CLI → API (fuente de verdad)
│  ├─ examples/{valid,invalid}/      # eventos de ejemplo: CI exige que schema, Zod y Go coincidan
│  ├─ fixtures/event-id.json         # vectores de la serialización de eventId (D110)
│  └─ openapi.yaml                    # API REST (genera el cliente TS de web)
├─ cli/                               # módulo Go
│  ├─ cmd/{forge,forge-daemon}/       # main del CLI y del guardián de Windows
│  └─ internal/
│     ├─ receiver/                    # receptor OTLP/HTTP local (12)
│     ├─ journal/                     # diario de señales (12)
│     ├─ hook/                        # avisos de carpeta de los hooks de las herramientas (12)
│     ├─ translate/                   # ACL de harnesses: un traductor por herramienta (04)
│     │  └─ signals/                  # lista blanca de cada herramienta y su filtro (12)
│     ├─ event/                       # tipos del contrato UsageEvent v1 (generados), Validate con el schema embebido, ID (D110)
│     ├─ queue/                       # cola local SQLite + envío con reintentos
│     ├─ gitctx/                      # cwd → repo canónico, rama
│     ├─ auth/                        # device flow Keycloak
│     ├─ credentials/                 # almacenamiento de tokens
│     ├─ service/                     # instalación como servicio por SO
│     ├─ harnesscfg/                  # activar telemetría / statusline / plugin por harness
│     ├─ api/                         # cliente HTTP del servidor
│     └─ tui/                         # componentes Bubble Tea (setup, login, status, doctor) + theme
├─ server/
│  ├─ config/work-calendar/        # calendario laboral, un YAML por año (D108)
│  └─ src/
│     ├─ shared/contracts/            # Zod de usage-event.v1 (generado, `make gen`)
│     ├─ shared/kernel/               # tipos base: Money, Decimal, Ids, Day, Period, Result (D128), Clock, WorkCalendar
│     ├─ shared/audit/                # audit_log de solo añadir, puerto audit.record (D116)
│     ├─ shared/sweeps/               # última pasada de cada job periódico (sweep_runs)
│     ├─ modules/
│     │  ├─ identity/                 # personas, dispositivos, permisos
│     │  ├─ catalog/                  # clientes, proyectos, partidas, work items
│     │  ├─ usage/                    # ingesta de UsageEvent, sesiones
│     │  ├─ attribution/              # resolución, asignaciones manuales, congelado
│     │  ├─ pricing/                  # modelos canónicos, precios fechados, FX, suscripciones
│     │  ├─ periods/                  # estado abierto/cerrado de cada mes (D115)
│     │  ├─ valuation/                # valoración por evento, cierre (snapshot y ajustes)
│     │  ├─ timesheets/               # «Horas»: horas sugeridas, confirmación, exportación
│     │  ├─ distribution/             # releases del CLI e instaladores (D134)
│     │  └─ reporting/                # read models, dashboards, informes
│     │     cada módulo: domain/ application/ adapters/{in,out}/ index.ts (API pública)
│     ├─ integrations/                # ACL externas: redmine/ github/ modelsdev/ ecb/ keycloak/
│     └─ main/                        # api.ts, worker.ts, composición (DI manual), instrumentation.ts (OpenTelemetry, D130)
├─ web/
├─ deploy/                            # compose/ (generado por Aspire), keycloak/, README (runbook)
└─ docs/
```

## Estilo arquitectónico: monolito modular hexagonal

```
   adapters/in (HTTP, jobs, webhooks)
            │
            ▼
   application (casos de uso; define PUERTOS)  ──►  domain (entidades, VO, reglas puras)
            ▲
            │ implementan puertos
   adapters/out (Postgres)   integrations/* (ACL: Redmine, GitHub, models.dev, BCE)
```

**Reglas de dependencia** (verificadas en CI con `dependency-cruiser`):

1. `domain` solo importa su propio `domain` y `shared/kernel`. Sin I/O, sin fechas del sistema (usa `Clock`), sin librerías externas.
2. `application` importa su `domain` y la API pública (`index.ts`) de otros módulos. Nunca el `domain` interno de otro módulo.
3. `integrations/*` implementa puertos declarados por `application` de algún módulo. Los formatos externos (*time_entry*) solo aparecen aquí y en `adapters/`; los de cada herramienta (*nano_aiu*), en el CLI. «Issue» es vocabulario propio (`03-domain.md` § Lenguaje ubicuo).
4. `main/` es el único que conoce todo (composición manual, sin contenedor DI). Los nombres de herramientas y de sistemas externos pueden salir en los adaptadores, en `integrations/`, en `main/` y en la configuración; nunca en `domain/` ni en `application/`.
5. Módulos se comunican por **llamadas síncronas a su API pública** o por **jobs** (pg-boss) para trabajo asíncrono. Sin bus de eventos externo.

**Errores (D128).** Un fallo esperado es un valor: `Result<T, E>` con `E` tipado, desde el dominio hasta el adaptador de entrada, que lo traduce (HTTP → `problem+json`, job → completar o fallar con motivo). Las excepciones quedan para lo inesperado y llegan al manejador global (500) o paran el proceso. Los adaptadores de salida e `integrations/*` convierten las excepciones de sus librerías en errores del puerto.

## Flujos principales

**Ingesta** — la herramienta envía su telemetría → receptor → diario → traductor → `UsageEvent v1` → cola local → `POST /v1/ingest/events` (lotes ≤ 500, gzip) → `usage` valida y hace upsert idempotente por `eventId` → despierta los barridos `attribution.resolve` y `valuation.value`, que procesan todo consumo sin imputación o valoración vigente (D102).

**Imputación** — `attribution` resuelve cada evento (ver 05) → si no resuelve, el evento aparece en «Horas» como "Sin tarea" (D62, D85). Cambios del campo "Redmine" de una issue o ramas vinculadas → job `attribution.recompute` con el ámbito mínimo, solo en meses abiertos; asignar en «Horas» recalcula en el acto. La imputación resuelve por separado la issue (análisis) y la tarea (contabilidad) (D98).

**Valoración** — `valuation` calcula unidades, coste y tarifa API por evento con precio, precio por unidad y FX de la fecha (ver 06).

**Integraciones** — jobs periódicos y webhooks pasan por ACL: Redmine (proyectos, miembros, partidas, horas de todo el proyecto, exportación de horas), GitHub (issues con tipo y etiquetas, ramas vinculadas, PRs con tamaño, revisiones y CI, campo Redmine, comentario de coste), models.dev (snapshot diario de precios), BCE (FX diario).

## Escalabilidad (sin sobre-ingeniería)

- Volumen estimado: 7 personas × ~1.500 llamadas/día ≈ 10k eventos/día ≈ 4M/año. Postgres con índices por `(person_id, occurred_at)` y `(period)` sobra. Sin particionado inicial; añadir particionado mensual de `usage_events` si se superan ~50M filas.
- Read models: vistas SQL y vistas materializadas refrescadas por job (cada 5 min y al arrancar el worker, si algo cambió). Sin almacén analítico separado.
- Escalar a más equipos: el modelo admite añadir `team_id` más adelante; no se implementa ahora.

## Mantenibilidad

- Añadir un harness que publique OpenTelemetry = su tabla de equivalencias en `cli/internal/translate/` con fixtures + su activación en `cli/internal/harnesscfg/` + fila en `channel_mappings` (migración, D96). El servidor no cambia de código de dominio (`tool.kind` es una cadena validada por patrón, no un enum).
- Añadir una herramienta externa = un adaptador nuevo en `server/src/integrations/` que implementa puertos existentes.
- El contrato `usage-event.v1` solo admite cambios **aditivos**; un cambio incompatible crea `v2` y el servidor acepta ambos durante la transición. El servidor **ignora los campos desconocidos** (schema sin `additionalProperties: false`, Zod en `strip`, con log y métrica por campo ignorado) y un campo nuevo se publica antes en `server-v*` que en `cli-v*` (D112).
- Versionado del CLI: el servidor publica `minCliVersion`; el daemon se auto-actualiza (`forge update`) si queda por debajo.
