# 07 · Modelo de datos (PostgreSQL)

Una base de datos `forge` en el Postgres existente. Un **esquema por módulo** para hacer visible la propiedad de las tablas (un módulo solo escribe en su esquema; lee de otros solo vía su API o vistas publicadas en `reporting`). Migraciones con Drizzle Kit, solo hacia delante. IDs `uuid` v7 (ordenables). Importes en `numeric(18,6)`; tokens en `bigint`. Requiere **Postgres ≥ 15** (`UNIQUE NULLS NOT DISTINCT`); P1.2 lo comprueba y, si hace falta, lo actualiza (lo gestiona el equipo).

**Referencias a un consumo**: siempre `usage_event_id uuid → usage.usage_events.id`. El `event_id` (hash) solo sirve para deduplicar en la ingesta.

## identity

```sql
persons(id, keycloak_sub UNIQUE, email, name,         -- permisos en Keycloak (D63)
        redmine_user_id NULL UNIQUE,                     -- de /users/current.json al guardar la clave
        created_at, deactivated_at)
devices(id, person_id → persons, label, os /*darwin|linux|windows|wsl*/, arch,
        cli_version, last_seen_at, created_at, revoked_at)
device_status(device_id PRIMARY KEY → devices, at, cli_version,
        collectors jsonb          /*por recolector: detectado, versión del harness, rango probado, estado ok|untested|paused,
                                    motivo y desde cuándo, registros malformados por motivo, último evento (D104)*/,
        discarded_channels jsonb  /*D58: contador por herramienta + proveedor*/,
        doctor jsonb)             -- último heartbeat; alimenta /admin/health y Ajustes › Dispositivos
resync_requests(id, tool_kind, tool_version NULL /*todas si es nulo*/, since date,
        min_cli_version, reason, requested_by → persons, requested_at)   -- D104: relectura pedida por un manager
resync_request_devices(request_id → resync_requests, device_id → devices,
        delivered_at NULL, done_at NULL, PRIMARY KEY(request_id, device_id))
        -- se crea una fila por dispositivo que tenga ese harness (y versión) en su último heartbeat;
        -- la respuesta del heartbeat lleva las pendientes y el siguiente heartbeat las confirma
credentials(person_id, system /*redmine*/, secret_ciphertext, key_version, updated_at,
        PRIMARY KEY(person_id, system))   -- cifrado AES-256-GCM con clave de entorno
```

## catalog

```sql
clients(id, name UNIQUE, aliases text[], internal bool, archived_at)   -- D86: solo se crean en Forge; internal no se archiva
projects(id, client_id → clients, name, aliases text[], archived_at)
repositories(id, canonical UNIQUE /*github.com/org/repo*/, default_branch)   -- se crea al aparecer en un work item o en un uso
project_members(project_id, external_user /*id usuario Redmine*/, person_id NULL, synced_at,
        PRIMARY KEY(project_id, external_user))   -- D52, D68
charge_codes(id, project_id → projects, name, status /*open|closed*/, assignee_external_user NULL,
        estimated_hours numeric(8,2) NULL)   -- partidas; horas estimadas de Redmine (D90)
work_items(id, repository_id, number, title, state, charge_code_id NULL,
        charge_code_error NULL /*not_found|closed|unknown_project|conflict, D67*/,
        type NULL /*tipo de issue de GitHub; nulo = "Sin tipo", D93*/, labels text[],
        closed_at NULL, state_reason NULL /*completed|not_planned|duplicate*/, reopened_count int DEFAULT 0,
        updated_at)
work_item_branches(work_item_id, repository_id, branch, source /*linked|name_hint*/, created_at NULL)
change_requests(id, repository_id, number, title, head_branch, base_branch,
        head_branch_created_at NULL, state, created_at, ready_at NULL /*sale de borrador; = created_at si nunca lo fue*/,
        merged_at NULL, closed_at NULL,
        additions int NULL, deletions int NULL, changed_files int NULL, commits int NULL,   -- D90
        cost_comment_id NULL)   -- ventana de coste de la PR; base_branch detecta ramas de integración (D75)
change_request_reviews(change_request_id, external_id, state /*approved|changes_requested|commented|dismissed*/,
        by_bot bool, commit_sha, submitted_at, PRIMARY KEY(change_request_id, external_id))   -- solo metadatos; rondas = commit_sha distintos con by_bot = false
change_request_checks(change_request_id, head_sha, kind /*check_suite|workflow_run*/, external_id, name,
        conclusion, attempt int, completed_at, PRIMARY KEY(kind, external_id, attempt))   -- CI en rojo antes del merge y re-runs (D90)
change_request_work_items(change_request_id, work_item_id)
external_refs(id, entity_type, entity_id, system, kind, external_id, meta jsonb,
        UNIQUE(system, kind, external_id))
-- meta guarda datos propios del sistema externo que el dominio no necesita (opacos)
```

## usage

```sql
channel_mappings(tool_kind, provider_raw /*'*' comodín; la entrada exacta gana; seed por migración, sin edición desde la SPA (D96)*/,
        subscription_id → pricing.subscriptions, PRIMARY KEY(tool_kind, provider_raw))
sessions(id, device_id, tool_kind, external_id, started_at, last_event_at,
        UNIQUE(device_id, tool_kind, external_id))   -- sin título: opt-in fuera del MVP (D80)
usage_events(
  id uuid, event_id text UNIQUE,                 -- hash determinista del contrato
  person_id, device_id, session_id, tool_kind, tool_version,
  subscription_id NULL, provider_raw, model_raw, model_id NULL,
  occurred_at timestamptz, period char(7),       -- 'YYYY-MM' Europe/Madrid
  tok_input, tok_output, tok_cache_read, tok_cache_write_5m, tok_cache_write_1h, tok_reasoning bigint,
  reported_cost_usd NULL, reported_credits NULL,
  ctx_repo NULL, ctx_branch NULL, ctx_path NULL /*relativa al home; agrupa lo pendiente en «Horas»*/, ctx_path_kind,
  speed /*standard|fast*/ DEFAULT 'standard', parser_rev int,   -- D57, D56
  duration_ms NULL, estimated bool, ingested_at,
  initiator NULL /*user|agent|subagent|compaction, D89*/, effort NULL /*low|medium|high|max*/,
  context_limit int NULL /*prompt máximo que permite el harness, D107*/,
  measures_replaced_at NULL,                     -- D56: medidas sustituidas en sitio; antes/después en audit_log
  late_for_closed_period bool DEFAULT false)
-- índices: (person_id, occurred_at), (period), (ctx_repo, ctx_branch), (session_id)
```

## pricing

```sql
subscriptions(id, code UNIQUE, name, unit /*credits|usd*/,
        fallback_price_provider NULL /*p. ej. tensorx, github-copilot: precio si no hay coste reportado*/)
        -- la crea P1.3a (seed, la necesita channel_mappings); P2.1 añade el resto del módulo
subscription_unit_prices(subscription_id, unit_price_usd numeric(12,6), valid_from date,
        PRIMARY KEY(subscription_id, valid_from))   -- solo unit = credits (D81)
models(id /*anthropic/claude-sonnet-5.5*/, vendor, display_name, api_price_provider, fast_mode_multiplier numeric DEFAULT 2,
        context_window int NULL /*models.dev limit.context; último respaldo del límite efectivo de contexto (D91, D107)*/)
model_aliases(id, raw, tool_kind NULL, model_id NULL, status /*auto|confirmed|pending|unpriced*/,
        UNIQUE NULLS NOT DISTINCT (raw, tool_kind))
price_versions(id, provider, model_key, input, output, cache_read, cache_write,
        cache_write_1h NULL, reasoning NULL, over_200k jsonb NULL, tiers jsonb NULL, valid_from date, source_hash)
fx_rates(date PRIMARY KEY, usd_eur numeric(12,6), source)
```

## attribution

```sql
-- Sin reglas ni repartos (D85): una imputación resuelta apunta a una sola partida
active_contexts(id, person_id, device_id NULL, charge_code_id NULL, work_item_id NULL,   -- exactamente uno
        starts_at, ends_at NULL)
attributions(usage_event_id PRIMARY KEY, status /*resolved|unresolved*/,
        source /*de la partida: manual|active_context|work_item*/ NULL,
        charge_code_id NULL /*obligatoria si resolved*/,
        work_item_id NULL, work_item_source NULL /*manual|active_context|branch; independiente de la partida, D98*/,
        frozen_at NULL /*D70: día confirmado*/, version int, resolved_at)
sweep_runs(job PRIMARY KEY /*attribution.resolve*/, last_started_at, last_finished_at NULL,
        last_succeeded_at NULL, processed int, error text NULL)   -- D102, D105: última pasada del barrido; los pendientes se cuentan al consultar
-- índices: (charge_code_id), (work_item_id)
manual_assignments(usage_event_id PRIMARY KEY, charge_code_id NULL, work_item_id NULL,   -- exactamente uno
        by_person_id, at)   -- «Horas», sin tarea
confirmed_days(person_id, day date, confirmed_at, PRIMARY KEY(person_id, day))   -- lo registra timesheets con confirmDay (D70)
```

## valuation

```sql
valuations(usage_event_id PRIMARY KEY, units numeric, unit /*credits|usd*/,
        cost_usd, api_cost_usd,   -- D81: coste = créditos × precio por crédito, o USD medidos
        units_method /*reported|calculated|estimated*/, unit_price_usd NULL,
        price_version_id NULL, api_price_version_id NULL, fx_rate_date, version int, valued_at)
periods(period PRIMARY KEY, status /*open|closed*/, closed_at, closed_by, snapshot_version int)
period_snapshots(period, snapshot_version, adjusts_period NULL /*D55: fila de ajuste de un mes anterior*/,
        person_id, client_id, project_id, charge_code_id NULL,
        work_item_id NULL, subscription_id, model_id, tool_kind,
        units, cost_eur, api_cost_eur, events int)
audit_log(id, at, actor_person_id, action, entity_type, entity_id, payload jsonb)
sweep_runs(job PRIMARY KEY /*valuation.value*/, last_started_at, last_finished_at NULL,
        last_succeeded_at NULL, processed int, error text NULL)   -- igual que en attribution: cada módulo escribe la suya (D105)
```

## timesheets

El calendario laboral (D108) **no tiene tabla**: son ficheros YAML por año en `server/config/work-calendar/` que el servidor lee al arrancar.

```sql
-- «Horas» (D62): una confirmación por persona-día; una línea por tarea (D71)
daily_timesheets(person_id, day date, status /*open|confirmed*/, confirmed_at NULL,
        PRIMARY KEY(person_id, day))
timesheet_lines(id, person_id, day date, charge_code_id, minutes_suggested, minutes_final NULL, source_windows jsonb,
        UNIQUE(person_id, day, charge_code_id))   -- lo "sin tarea" no es línea: son attributions sin resolver
time_entry_exports(id, person_id, day date, charge_code_id, hours numeric(6,2),
        external_id NULL /*id Redmine*/, status /*pending|sent|failed|deleted*/, error NULL, updated_at,
        UNIQUE(person_id, day, charge_code_id))   -- una entrada por tarea-día; reconciliación D70
project_time_entries(external_id PRIMARY KEY /*id Redmine*/, project_id, charge_code_id NULL,
        person_id NULL /*por persons.redmine_user_id*/, external_user, day date,
        hours numeric(6,2), synced_at, deleted_at NULL)   -- horas de todo el proyecto (D52)
```

## Vistas de lectura (`reporting`)

- `v_event_costs`: evento × imputación (partida, proyecto, cliente, work item) × valoración en EUR (base de todo).
- `mv_daily_person_project`: agregado diario (materializada, refresco 5 min, job `reporting.refresh`).
- `mv_change_request_costs`: coste por PR y herramienta (ventana de la rama salvo ramas de integración, D75, D83).
- `v_context_limits` (D107): último `context_limit` visto por `(provider_raw, model_id)`. Límite efectivo de una llamada = `coalesce(usage_events.context_limit, v_context_limits, models.context_window)`.
- `mv_session_stats` (D89, D106): por sesión, llamadas, turnos de la persona (`initiator = user`), límite efectivo, contexto máximo y su % (`peak_context_pct`), si es **sesión con contexto alto** (`high_context`, ≥ 3 llamadas por encima del 70 %) y su coste, compactaciones, % de coste en subagentes, tasa de caché (`cacheRead / contexto`), duración y coste.
- `mv_work_units` (D88, D90, D99): por work item, con su fecha de entrega (cerrada `completed` tras el despliegue y con usos), tipo, coste, sesiones, sesiones con contexto alto, personas, mezcla de modelo y esfuerzo con el esfuerzo dominante (el de más coste, D106), horas (Forge y Redmine, estimadas), PR(s) con tamaño, etapas (rama creada → lista → primera revisión → merge), rondas, CI en rojo, cerrada sin merge y reaperturas. Base de Issues, de la ficha, de Equipo y de las medianas por tipo.

Las notas de la semana, los hallazgos de Equipo y las notas de Proyectos no se guardan: se calculan al pedir el dashboard con las reglas de `11-insights.md` (D106) sobre estas vistas. La API devuelve la regla y sus cifras (`{rule, facts}`) y la SPA rellena la plantilla.

Periodos cerrados se leen de `period_snapshots`; abiertos de las vistas vivas.

## Retención

- `usage_events`: indefinida (son metadatos y base de auditoría).
- `attributions`/`valuations`: solo versión vigente (el histórico queda en `period_snapshots`).
- `audit_log`: indefinida.
