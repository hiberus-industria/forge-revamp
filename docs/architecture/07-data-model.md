# 07 · Modelo de datos (PostgreSQL)

Una base de datos `forge` en el Postgres existente. Un **esquema por módulo** para hacer visible la propiedad de las tablas (un módulo solo escribe en su esquema; lee de otros solo vía su API o vistas publicadas en `reporting`). Migraciones con Drizzle Kit, solo hacia delante. IDs `uuid` v7 (ordenables). Importes en `numeric(18,6)`; tokens en `bigint`. Requiere **Postgres ≥ 15** (`UNIQUE NULLS NOT DISTINCT`); si el Postgres existente es anterior, usar valor centinela en lugar de NULL en esas claves.

**Referencias a un consumo**: siempre `usage_event_id uuid → usage.usage_events.id`. El `event_id` (hash) solo sirve para deduplicar en la ingesta.

## identity

```sql
persons(id, keycloak_sub UNIQUE, email, name, functional_role /*pm|qa|dev|manager*/,
        daily_hours numeric(4,2) DEFAULT 8,             -- jornada, para el aviso de "Mi día"
        session_titles_opt_in bool DEFAULT false, created_at, deactivated_at)
devices(id, person_id → persons, label, os /*darwin|linux|windows|wsl*/, arch,
        cli_version, last_seen_at, created_at, revoked_at)
credentials(person_id, system /*redmine*/, secret_ciphertext, key_version, updated_at,
        PRIMARY KEY(person_id, system))   -- cifrado AES-256-GCM con clave de entorno
```

## catalog

```sql
clients(id, name, aliases text[], internal bool, folder_slug UNIQUE, archived_at)        -- D62: 1er nivel de @forge/projects
projects(id, client_id → clients, name, aliases text[], product_id NULL → products,
        folder_slug, default_charge_code_id NULL, archived_at,
        UNIQUE(client_id, folder_slug))                    -- D62: 2º nivel; tarea por defecto para "Mi día"
products(id, name, aliases text[], folder_slug UNIQUE)   -- @forge/projects/<product>/ → reparto; no colisiona con clients.folder_slug
allocation_keys(id, product_id, valid_from, valid_to NULL)
allocation_key_shares(allocation_key_id, project_id, share numeric(5,4))   -- Σ = 1
repositories(id, canonical UNIQUE /*github.com/org/repo*/, default_branch)
charge_codes(id, project_id → projects, name, status /*open|closed*/)        -- partidas
work_items(id, repository_id, number, title, state, charge_code_id NULL, updated_at)
work_item_branches(work_item_id, repository_id, branch, source /*linked|name_hint*/)
change_requests(id, repository_id, number, title, author_person_id NULL, head_branch,
        state, merged_at, cost_comment_id NULL)
change_request_work_items(change_request_id, work_item_id)
external_refs(id, entity_type, entity_id, system, kind, external_id, meta jsonb,
        UNIQUE(system, kind, external_id))
-- meta guarda datos propios del sistema externo, p. ej. la actividad Redmine por defecto de un proyecto
```

## usage

```sql
channel_mappings(tool_kind, provider_raw /*'*' comodín*/, subscription_id → pricing.subscriptions, PRIMARY KEY(tool_kind, provider_raw))
sessions(id, device_id, tool_kind, external_id, title NULL, started_at, last_event_at,
        UNIQUE(device_id, tool_kind, external_id))
usage_events(
  id uuid, event_id text UNIQUE,                 -- hash determinista del contrato
  person_id, device_id, session_id, tool_kind, tool_version,
  subscription_id NULL, provider_raw, model_raw, model_id NULL,
  occurred_at timestamptz, period char(7),       -- 'YYYY-MM' Europe/Madrid
  tok_input, tok_output, tok_cache_read, tok_cache_write_5m, tok_cache_write_1h, tok_reasoning bigint,
  reported_cost_usd NULL, reported_credits NULL,
  ctx_repo NULL, ctx_branch NULL, ctx_path NULL /*'@forge/projects/…' si está bajo la raíz de trabajo, D62*/, ctx_path_kind,
  speed /*standard|fast*/ DEFAULT 'standard', parser_rev int,   -- D57, D56
  duration_ms NULL, estimated bool, ingested_at, superseded_at NULL, late_for_closed_period bool DEFAULT false)
-- índices: (person_id, occurred_at), (period), (ctx_repo, ctx_branch), (session_id)
```

## pricing

```sql
subscriptions(id, code UNIQUE, name, billing_model, unit /*credits|usd*/,
        fallback_price_provider NULL /*p. ej. tensorx, github-copilot: precio si no hay coste reportado*/)
models(id /*anthropic/claude-sonnet-5.5*/, vendor, display_name, catalog_provider, fast_mode_multiplier numeric DEFAULT 2)
model_aliases(id, raw, tool_kind NULL, model_id NULL, status /*auto|confirmed|pending|no_catalog*/,
        UNIQUE NULLS NOT DISTINCT (raw, tool_kind))
price_versions(id, provider, model_key, input, output, cache_read, cache_write,
        cache_write_1h NULL, reasoning NULL, over_200k jsonb NULL, valid_from date, source_hash)
fx_rates(date PRIMARY KEY, usd_eur numeric(12,6), source)
plan_templates(id, subscription_id, name, seat_price_usd, included_units, overage_unit_price_usd,
        overage_allowed bool, nominal_unit_value_usd, valid_from, valid_to NULL)
plan_assignments(id, person_id, plan_template_id, valid_from, valid_to NULL,
        included_units_override NULL, overage_allowed_override NULL, note)
```

## attribution

```sql
-- La carpeta de trabajo (@forge/projects/<client>/<project>) no es una fila: sale de catalog.folder_slug (D62)
attribution_rules(id, kind /*path|repo*/, scope /*personal|global*/, owner_person_id NULL,
        path_prefix NULL, repository_id NULL, repo_subpath NULL,
        target_project_id NULL, target_product_id NULL,   -- exactamente uno
        created_by, created_at, archived_at)
active_contexts(id, person_id, device_id NULL, project_id, charge_code_id NULL, starts_at, ends_at NULL)
attributions(usage_event_id PRIMARY KEY, status /*resolved|unresolved*/,
        source /*active_context|work_item|project_folder|folder_rule|repo_rule|manual*/,
        rule_id NULL, work_item_id NULL, version int, resolved_at)
attribution_splits(id, usage_event_id, project_id, charge_code_id NULL, work_item_id NULL, share numeric(5,4),
        UNIQUE NULLS NOT DISTINCT (usage_event_id, project_id, charge_code_id))
manual_assignments(usage_event_id PRIMARY KEY, project_id NULL, product_id NULL, by_person_id, at)   -- "Mi día", sin proyecto
```

## valuation

```sql
valuations(usage_event_id PRIMARY KEY, plan_units numeric, plan_unit /*credits|usd*/,
        cost_usd, catalog_cost_usd,   -- D61: coste = incluido × nominal + exceso × precio exceso
        included_units_part, overage_units_part, units_method /*reported|calculated|estimated*/,
        price_version_id NULL, catalog_price_version_id NULL, fx_rate_date, version int, valued_at)
seat_charges(person_id, subscription_id, period, seat_cost_usd, consumed_included_usd,
        unused_seat_usd /*→ proyecto interno Licencias, D61*/, fx_rate_date, provisional bool,
        PRIMARY KEY(person_id, subscription_id, period))
periods(period PRIMARY KEY, status /*open|closed*/, closed_at, closed_by, snapshot_version int)
period_snapshots(period, snapshot_version, adjusts_period NULL /*D55: fila de ajuste de un mes anterior*/,
        person_id, client_id, project_id, charge_code_id NULL,
        work_item_id NULL, subscription_id, model_id, tool_kind,
        plan_units, cost_eur, catalog_cost_eur, events int)   -- el asiento sin consumir entra como filas del proyecto Licencias
audit_log(id, at, actor_person_id, action, entity_type, entity_id, payload jsonb)
```

## timesheets

```sql
-- "Mi día" (D62): una confirmación por persona-día; una línea por proyecto
daily_timesheets(person_id, day date, status /*open|confirmed*/, confirmed_at NULL,
        PRIMARY KEY(person_id, day))
timesheet_lines(id, person_id, day date, project_id, charge_code_id NULL,
        minutes_suggested, minutes_final NULL, source_windows jsonb,
        UNIQUE(person_id, day, project_id))        -- charge_code_id = tarea de ese proyecto ese día
time_entry_exports(id, timesheet_line_id, system /*redmine*/, external_id, exported_at, error NULL)
project_time_entries(external_id PRIMARY KEY /*id Redmine*/, project_id, charge_code_id NULL,
        person_id NULL /*si el usuario Redmine casa con una persona*/, external_user, day date,
        hours numeric(6,2), synced_at, deleted_at NULL)   -- horas de todo el proyecto (D52)
```

## Vistas de lectura (`reporting`)

- `v_event_costs`: evento × split × valoración en EUR (base de todo).
- `mv_daily_person_project`: agregado diario (materializada, refresco 5 min).
- `mv_change_request_costs`: coste por PR y rol.
- `v_plan_utilization`: unidades vs incluido por persona-plan-mes.

Periodos cerrados se leen de `period_snapshots`; abiertos de las vistas vivas.

## Retención

- `usage_events`: indefinida (son metadatos y base de auditoría).
- `attributions`/`valuations`: solo versión vigente (el histórico queda en `period_snapshots`).
- `audit_log`: indefinida.
