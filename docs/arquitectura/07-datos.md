# 07 · Modelo de datos (PostgreSQL)

Una base de datos `forge` en el Postgres existente. Un **esquema por módulo** para hacer visible la propiedad de las tablas (un módulo solo escribe en su esquema; lee de otros solo vía su API o vistas publicadas en `reporting`). Migraciones con Drizzle Kit, solo hacia delante. IDs `uuid` v7 (ordenables). Importes en `numeric(18,6)`; tokens en `bigint`.

## identity

```sql
persons(id, keycloak_sub UNIQUE, email, name, functional_role /*pm|qa|dev|manager*/,
        work_root_hint, session_titles_opt_in bool DEFAULT false, created_at, deactivated_at)
devices(id, person_id → persons, label, os /*darwin|linux|windows|wsl*/, arch,
        cli_version, last_seen_at, created_at, revoked_at)
credentials(person_id, system /*redmine*/, secret_ciphertext, key_version, updated_at,
        PRIMARY KEY(person_id, system))   -- cifrado AES-256-GCM con clave de entorno
```

## catalog

```sql
clients(id, name, aliases text[], internal bool, archived_at)
projects(id, client_id → clients, name, aliases text[], product_id NULL → products, archived_at)
products(id, name, aliases text[])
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
```

## usage

```sql
subscriptions(id, code UNIQUE, name, billing_model, unit /*credits|usd*/)
channel_mappings(tool_kind, provider_raw /*'*' comodín*/, subscription_id, PRIMARY KEY(tool_kind, provider_raw))
sessions(id, device_id, tool_kind, external_id, title NULL, started_at, last_event_at,
        UNIQUE(device_id, tool_kind, external_id))
usage_events(
  id uuid, event_id text UNIQUE,                 -- hash determinista del contrato
  person_id, device_id, session_id, tool_kind, tool_version,
  subscription_id NULL, provider_raw, model_raw, model_id NULL,
  occurred_at timestamptz, period char(7),       -- 'YYYY-MM' Europe/Madrid
  tok_input, tok_output, tok_cache_read, tok_cache_write_5m, tok_cache_write_1h, tok_reasoning bigint,
  reported_cost_usd NULL, reported_credits NULL, reported_nano_units NULL,
  ctx_repo NULL, ctx_branch NULL, ctx_path NULL, ctx_path_kind,
  duration_ms NULL, estimated bool, ingested_at, late_for_closed_period bool DEFAULT false)
-- índices: (person_id, occurred_at), (period), (ctx_repo, ctx_branch), (session_id)
```

## pricing

```sql
models(id /*anthropic/claude-sonnet-5.5*/, vendor, display_name, catalog_provider)
model_aliases(raw, tool_kind NULL, model_id NULL, status /*auto|confirmed|pending*/, PRIMARY KEY(raw, tool_kind))
price_versions(id, provider, model_key, input, output, cache_read, cache_write,
        cache_write_1h NULL, reasoning NULL, over_200k jsonb NULL, valid_from date, source_hash)
fx_rates(date PRIMARY KEY, usd_eur numeric(12,6), source)
plan_templates(id, subscription_id, name, seat_price_usd, included_units, overage_unit_price_usd,
        overage_allowed bool, nominal_unit_value_usd, pool_scope /*person|org*/, valid_from, valid_to NULL)
plan_assignments(id, person_id, plan_template_id, valid_from, valid_to NULL,
        included_units_override NULL, overage_allowed_override NULL, note)
```

## attribution

```sql
attribution_rules(id, kind /*path|repo*/, scope /*personal|global*/, owner_person_id NULL,
        path_prefix NULL, repository_id NULL, repo_subpath NULL,
        target_project_id NULL, target_product_id NULL,   -- exactamente uno
        created_by, created_at, archived_at)
active_contexts(id, person_id, device_id NULL, project_id, charge_code_id NULL, starts_at, ends_at NULL)
attributions(event_id PRIMARY KEY → usage_events.id, status /*resolved|unresolved*/,
        source, rule_id NULL, work_item_id NULL, version int, resolved_at)
attribution_splits(event_id, project_id, charge_code_id NULL, share numeric(5,4),
        PRIMARY KEY(event_id, project_id, charge_code_id))
manual_assignments(event_id PRIMARY KEY, project_id, charge_code_id NULL, by_person_id, at)
```

## valuation

```sql
valuations(event_id PRIMARY KEY, plan_units numeric, plan_unit /*credits|usd*/,
        plan_value_usd, variable_cost_usd, catalog_cost_usd,
        included_units_part, overage_units_part, over_limit bool, units_method /*reported|calculated|estimated*/,
        price_version_id NULL, catalog_price_version_id NULL, fx_rate_date, version int, valued_at)
seat_charges(person_id, subscription_id, period, seat_cost_usd, fx_rate_date, provisional bool,
        PRIMARY KEY(person_id, subscription_id, period))
periods(period PRIMARY KEY, status /*open|closed*/, closed_at, closed_by, snapshot_version int)
period_snapshots(period, snapshot_version, person_id, client_id, project_id, charge_code_id NULL,
        work_item_id NULL, subscription_id, model_id, tool_kind,
        plan_units, plan_value_eur, variable_cost_eur, seat_cost_eur, real_cost_eur, catalog_cost_eur, events int)
audit_log(id, at, actor_person_id, action, entity_type, entity_id, payload jsonb)
```

## timesheets

```sql
time_suggestions(id, person_id, day date, charge_code_id, minutes_suggested, minutes_final NULL,
        status /*suggested|edited|confirmed|exported|dismissed*/, source_window jsonb)
time_entry_exports(id, suggestion_id, system /*redmine*/, external_id, exported_at, error NULL)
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
