# 07 · Modelo de datos (PostgreSQL)

Una base de datos `forge` en el Postgres existente. Un **esquema por módulo** para hacer visible la propiedad de las tablas (un módulo solo escribe en su esquema; lee de otros solo vía su API o vistas publicadas en `reporting`). Migraciones con Drizzle Kit, solo hacia delante. IDs `uuid` v7 (ordenables). Importes en `numeric(18,6)`; tokens en `bigint`. Requiere **Postgres ≥ 15** (`UNIQUE NULLS NOT DISTINCT`); P1.2 lo comprueba y, si hace falta, lo actualiza (lo gestiona el equipo).

**Referencias a un consumo**: siempre `usage_event_id uuid → usage.usage_events.id`. El `event_id` (hash) solo sirve para deduplicar en la ingesta.

## identity

```sql
persons(id, keycloak_sub UNIQUE, email, name, functional_role /*pm|qa|dev|manager*/,
        daily_hours numeric(4,2) DEFAULT 8,             -- jornada, para el aviso de "Mi día"
        github_login NULL UNIQUE,                        -- autor de PR → persona (D80)
        redmine_user_id NULL UNIQUE,                     -- de /users/current.json al guardar la clave
        created_at, deactivated_at)
devices(id, person_id → persons, label, os /*darwin|linux|windows|wsl*/, arch,
        cli_version, last_seen_at, created_at, revoked_at)
device_status(device_id PRIMARY KEY → devices, at, cli_version,
        collectors jsonb          /*por recolector: detectado, versión, último evento, errores de parseo*/,
        discarded_channels jsonb  /*D58: contador por herramienta + proveedor*/,
        doctor jsonb)             -- último heartbeat; alimenta /admin/health y Ajustes › Dispositivos
credentials(person_id, system /*redmine*/, secret_ciphertext, key_version, updated_at,
        PRIMARY KEY(person_id, system))   -- cifrado AES-256-GCM con clave de entorno
```

## catalog

```sql
clients(id, name, aliases text[], internal bool, folder_slug UNIQUE, archived_at)        -- D62: 1er nivel de @forge/projects
projects(id, client_id → clients, name, aliases text[], product_id NULL → products,
        folder_slug NULL, assignable bool DEFAULT true, default_charge_code_id NULL, archived_at,
        UNIQUE(client_id, folder_slug))   -- 2º nivel; "Licencias": sin carpeta y no asignable (D78)
products(id, name, aliases text[], folder_slug UNIQUE)   -- @forge/projects/<product>/ → reparto
-- clients.folder_slug y products.folder_slug comparten espacio: el dominio impide repetirlos (sin distinguir mayúsculas)
allocation_keys(id, product_id, valid_from, valid_to NULL)
allocation_key_shares(allocation_key_id, project_id, share numeric(5,4))   -- Σ = 1
repositories(id, canonical UNIQUE /*github.com/org/repo*/, default_branch,
        long_lived_branches text[] DEFAULT '{main,master,develop,release/*}')   -- D75; se crea al aparecer en una regla o un work item
project_members(project_id, external_user /*id usuario Redmine*/, person_id NULL, synced_at,
        PRIMARY KEY(project_id, external_user))   -- D52, D68
charge_codes(id, project_id → projects, name, status /*open|closed*/, assignee_external_user NULL)   -- partidas
work_items(id, repository_id, number, title, state, charge_code_id NULL,
        charge_code_error NULL /*not_found|closed|unknown_project|conflict, D67*/, updated_at)
work_item_branches(work_item_id, repository_id, branch, source /*linked|name_hint*/, created_at NULL)
change_requests(id, repository_id, number, title, author_person_id NULL, head_branch,
        head_branch_created_at NULL, state, created_at, merged_at NULL, closed_at NULL,
        cost_comment_id NULL)   -- ventana de coste de la PR (D75)
change_request_work_items(change_request_id, work_item_id)
external_refs(id, entity_type, entity_id, system, kind, external_id, meta jsonb,
        UNIQUE(system, kind, external_id))
-- meta guarda datos propios del sistema externo, p. ej. la actividad Redmine por defecto de un proyecto
```

## usage

```sql
channel_mappings(tool_kind, provider_raw /*'*' comodín; la entrada exacta gana*/,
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
  ctx_repo NULL, ctx_branch NULL, ctx_path NULL /*'@forge/projects/…' si está bajo ~/forge/projects, D62*/, ctx_path_kind,
  speed /*standard|fast*/ DEFAULT 'standard', parser_rev int,   -- D57, D56
  duration_ms NULL, estimated bool, ingested_at,
  measures_replaced_at NULL,                     -- D56: medidas sustituidas en sitio; antes/después en audit_log
  late_for_closed_period bool DEFAULT false)
-- índices: (person_id, occurred_at), (period), (ctx_repo, ctx_branch), (session_id)
```

## pricing

```sql
subscriptions(id, code UNIQUE, name, billing_model, unit /*credits|usd*/,
        fallback_price_provider NULL /*p. ej. tensorx, github-copilot: precio si no hay coste reportado*/)
        -- la crea P1.3a (seed, la necesita channel_mappings); P2.1 añade el resto del módulo
models(id /*anthropic/claude-sonnet-5.5*/, vendor, display_name, catalog_provider, fast_mode_multiplier numeric DEFAULT 2)
model_aliases(id, raw, tool_kind NULL, model_id NULL, status /*auto|confirmed|pending|no_catalog*/,
        UNIQUE NULLS NOT DISTINCT (raw, tool_kind))
price_versions(id, provider, model_key, input, output, cache_read, cache_write,
        cache_write_1h NULL, reasoning NULL, over_200k jsonb NULL, tiers jsonb NULL, valid_from date, source_hash)
fx_rates(date PRIMARY KEY, usd_eur numeric(12,6), source)
plan_templates(id, subscription_id, name, seat_price_usd, included_units, overage_unit_price_usd,
        nominal_unit_value_usd, valid_from, valid_to NULL)         -- sin overage_allowed (D77)
plan_assignments(id, person_id, plan_template_id, valid_from /*día 1*/, valid_to NULL /*último día del mes*/, note)
        -- meses completos, sin solapes y sin overrides (D74, D77)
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
        source /*manual|active_context|work_item|project_folder|folder_rule|repo_rule*/,
        rule_id NULL, work_item_id NULL, frozen_at NULL /*D70: día confirmado*/, version int, resolved_at)
attribution_splits(id, usage_event_id, project_id, charge_code_id NULL, work_item_id NULL, share numeric(5,4),
        UNIQUE NULLS NOT DISTINCT (usage_event_id, project_id, charge_code_id))
manual_assignments(usage_event_id PRIMARY KEY, project_id NULL, product_id NULL, by_person_id, at)   -- "Mi día", sin proyecto
confirmed_days(person_id, day date, confirmed_at, PRIMARY KEY(person_id, day))   -- lo registra timesheets con confirmDay (D70)
confirmed_day_tasks(person_id, day date, project_id, charge_code_id,
        PRIMARY KEY(person_id, day, project_id))   -- tarea elegida para los usos sin tarea de ese proyecto-día (D71)
```

## valuation

```sql
valuations(usage_event_id PRIMARY KEY, plan_units numeric, plan_unit /*credits|usd*/,
        cost_usd, catalog_cost_usd,   -- D61: coste = incluido × nominal + exceso × precio exceso
        included_units_part, overage_units_part, units_method /*reported|calculated|estimated*/,
        price_version_id NULL, catalog_price_version_id NULL, fx_rate_date, version int, valued_at)
seat_charges(person_id, subscription_id, period, seat_cost_usd, consumed_included_usd,
        unused_seat_usd /*→ proyecto interno Licencias, D61*/, fx_rate_date, provisional bool,
        PRIMARY KEY(person_id, subscription_id, period))   -- mes completo (D74)
periods(period PRIMARY KEY, status /*open|closed*/, closed_at, closed_by, snapshot_version int)
period_snapshots(period, snapshot_version, adjusts_period NULL /*D55: fila de ajuste de un mes anterior*/,
        person_id, client_id, project_id, charge_code_id NULL,
        work_item_id NULL, subscription_id, model_id, tool_kind,
        plan_units, cost_eur, catalog_cost_eur, events int)   -- el asiento sin consumir entra como filas del proyecto Licencias
audit_log(id, at, actor_person_id, action, entity_type, entity_id, payload jsonb)
```

## timesheets

```sql
-- "Mi día" (D62): una confirmación por persona-día; una línea por proyecto y tarea (D71)
daily_timesheets(person_id, day date, status /*open|confirmed*/, confirmed_at NULL,
        PRIMARY KEY(person_id, day))
timesheet_lines(id, person_id, day date, project_id,
        source_charge_code_id NULL /*tarea que traen los usos (issue); NULL = línea "sin tarea"*/,
        charge_code_id NULL /*tarea final*/, minutes_suggested, minutes_final NULL, source_windows jsonb,
        UNIQUE NULLS NOT DISTINCT (person_id, day, project_id, source_charge_code_id))
time_entry_exports(id, person_id, day date, project_id, charge_code_id, hours numeric(6,2),
        external_id NULL /*id Redmine*/, status /*pending|sent|failed|deleted*/, error NULL, updated_at,
        UNIQUE(person_id, day, project_id, charge_code_id))   -- una entrada por proyecto-tarea-día; reconciliación D70
project_time_entries(external_id PRIMARY KEY /*id Redmine*/, project_id, charge_code_id NULL,
        person_id NULL /*por persons.redmine_user_id*/, external_user, day date,
        hours numeric(6,2), synced_at, deleted_at NULL)   -- horas de todo el proyecto (D52)
```

## Vistas de lectura (`reporting`)

- `v_event_costs`: evento × split × valoración en EUR (base de todo).
- `mv_daily_person_project`: agregado diario (materializada, refresco 5 min, job `reporting.refresh`).
- `mv_change_request_costs`: coste por PR y rol (ventana de la rama, D75).
- `v_plan_utilization`: unidades vs incluido por persona-plan-mes.

Periodos cerrados se leen de `period_snapshots`; abiertos de las vistas vivas.

## Retención

- `usage_events`: indefinida (son metadatos y base de auditoría).
- `attributions`/`valuations`: solo versión vigente (el histórico queda en `period_snapshots`).
- `audit_log`: indefinida.
