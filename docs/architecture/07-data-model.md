# 07 · Modelo de datos (PostgreSQL)

Una base de datos `forge` en el Postgres existente. Un **esquema por módulo** para hacer visible la propiedad de las tablas (un módulo solo escribe en su esquema; escribe en otro solo llamando a la API pública del dueño, y lee de otros solo vía su API; `reporting` y `valuation` (el cierre de mes y el coste en euros de cada uso), además, con consultas SQL de solo lectura; D116). Migraciones con Drizzle Kit, solo hacia delante. IDs `uuid` v7 (ordenables). Importes en `numeric(18,6)`; tokens en `bigint`. Requiere **Postgres ≥ 15** (`UNIQUE NULLS NOT DISTINCT`) (lo gestiona el equipo).

**Referencias a un consumo**: siempre `usage_event_id uuid → usage.usage_events.id`. El `event_id` (hash) solo sirve para deduplicar en la ingesta.

## shared

```sql
sweep_runs(job PRIMARY KEY /*attribution.resolve|valuation.value|pricing.snapshot|catalog.syncRedmine|catalog.syncGithub|timesheets.exportPending|reporting.prComment|reporting.refresh; D171*/,
        last_started_at, last_finished_at NULL, last_succeeded_at NULL, processed int, error text NULL,
        config_hash text NULL /*valuation.value: huella de pricing y de channel_mappings aplicada (D117, D143); reporting.refresh: huella de lo que alimenta las vistas*/)
        -- D102, D105: última pasada de cada job periódico; cada job escribe solo su fila con el puerto de shared/sweeps; los pendientes se cuentan al consultar
audit_log(id, at, actor_person_id NULL, action, entity_type, entity_id, payload jsonb)   -- consulta técnica (SQL), sin pantalla; solo añadir; todos los módulos escriben con audit.record (D116)
```

## identity

```sql
persons(id, keycloak_sub UNIQUE, email, name,         -- permisos en Keycloak (D63)
        redmine_user_id NULL UNIQUE,                     -- de /users/current.json al guardar la clave (D116)
        onboarding_intro_at NULL, onboarding_dismissed_at NULL, -- Primeros pasos: lo que no se deduce (D169)
        created_at, deactivated_at NULL)
devices(id, person_id → persons, label, os /*darwin|linux|windows|wsl*/, arch,
        machine_hash /*sha256 del id de máquina del SO*/, created_at, revoked_at NULL)
        -- UNIQUE(person_id, machine_hash) WHERE revoked_at IS NULL: registro idempotente; uno revocado no impide
        -- dar de alta otro en la misma máquina; la última señal y la versión, solo en device_status (D123)
device_status(device_id PRIMARY KEY → devices, at, cli_version,
        tools jsonb               /*por herramienta: detectada, versión, estado ok|no_telemetry|missing_calls,
                                    motivo y desde cuándo, registros malformados por motivo, último uso (D104)*/,
        discarded_channels jsonb  /*D58: contador por herramienta + proveedor*/,
        rejected jsonb NULL       /*D218: usos rechazados en 30 días, por herramienta y motivo*/,
        doctor jsonb NULL)
                                  -- último heartbeat; alimenta /admin/health, Ajustes › Dispositivos y Primeros pasos
resync_requests(id, tool_kind, tool_version NULL /*todas si es nulo*/, since date,
        min_cli_version, reason, requested_by → persons, requested_at)   -- D104: volver a traducir el diario local, pedido por un manager
resync_request_devices(request_id → resync_requests, device_id → devices,
        delivered_at NULL, done_at NULL, PRIMARY KEY(request_id, device_id))
        -- se crea una fila por dispositivo que tenga ese harness (y versión) en su último heartbeat;
        -- la respuesta del heartbeat lleva las pendientes y el siguiente heartbeat las confirma;
        -- el estado (hecha, Forge antiguo, fuera tras 14 días sin heartbeat o revocado, pendiente) se deduce al leer (D170)
credentials(person_id, system /*redmine*/, secret_ciphertext, key_version, external_login /*login de Redmine, para mostrarlo*/,
        last4, invalid_at NULL /*401 de Redmine: no se usa hasta guardar otra*/, updated_at,
        PRIMARY KEY(person_id, system))   -- cifrado AES-256-GCM con la versión activa del anillo (D219)
```

## catalog

```sql
clients(id, name /*UNIQUE lower(name)*/, aliases text[], internal bool, archived_at NULL)   -- D86: solo se crean en Forge; internal no se archiva; seed «Hiberus Industria 5.0» (D78)
projects(id, client_id → clients, name, aliases text[], archived_at NULL)   -- archivado: no se sincroniza ni se ofrece para imputar (D147); enlace a Redmine en external_refs (redmine, project)
external_projects(system /*redmine*/, external_id, name, identifier, last_seen_at, dismissed_at NULL, last_hours_on NULL /*D148*/,
        closed bool /*cerrado en Redmine, D149*/, has_children bool /*agrupa subproyectos: no es candidato, D149*/,
        PRIMARY KEY(system, external_id))   -- candidatos (D23, D147): lo que ve alguna clave; dados de alta = con external_refs; descartados = dismissed_at
repositories(id, github_id bigint UNIQUE NULL /*id de GitHub, estable al renombrar o transferir, D118*/, canonical UNIQUE /*github.com/org/repo*/,
        aliases text[] /*nombres anteriores; ctx_repo casa con canonical o alias (D118)*/,
        default_branch NULL /*de repository.default_branch en cada webhook y en la sync; nulo fuera de la App*/,
        visibility NULL /*public|private|internal; en los públicos no se comenta, D177*/,
        issues_synced_at NULL /*cursor de catalog.syncGithub: issues cambiadas desde aquí (− 10 min); nulo = lectura entera, D151*/,
        change_requests_synced_at NULL /*cursor de las PRs (− 10 min); nulo = desde la instalación de la App, D75*/)   -- solo nace de la App: lista de la instalación, webhooks y sync (D153); un repo borrado y recreado con el mismo nombre pasa a canonical#<github_id>
project_members(project_id, external_user /*id usuario Redmine*/, person_id NULL, synced_at,
        PRIMARY KEY(project_id, external_user))   -- D52, D68; copia de memberships.json: lo que no devuelve se borra (D119)
charge_codes(id, project_id → projects, name, status /*open|closed*/, assignee_external_user NULL,
        estimated_hours numeric(8,2) NULL, synced_at, deleted_at NULL)   -- partidas; horas estimadas de Redmine (D90); borrada, movida o cerrada: D119
work_items(id, repository_id, number /*UNIQUE(repository_id, number)*/, title, state /*open|closed, D175*/, charge_code_id NULL,
        charge_code_error NULL /*not_found|closed|unknown_project|conflict, D67*/,
        charge_code_ref NULL /*valor del campo «Redmine» tal cual; nulo = vacío o en conflicto (D153)*/,
        type NULL /*tipo de issue de GitHub; nulo = "Sin tipo", D93*/, labels text[],
        closed_at NULL, state_reason NULL /*completed|not_planned|duplicate*/,
        deleted_at NULL /*issue borrada en GitHub: se conserva con sus usos (D118)*/, updated_at)
work_item_branches(work_item_id, repository_id, branch,
        PRIMARY KEY(work_item_id, repository_id, branch))   -- solo ramas vinculadas (linkedBranches); el número en el nombre se calcula al resolver (05). No se borra nunca: una rama renombrada añade fila (D118)
change_requests(id, repository_id, number /*UNIQUE(repository_id, number)*/, title, head_branch, base_branch,
        head_sha /*head actual: casa los avisos de CI*/, head_integration bool /*la head es rama de integración (05); se recalcula al entrar o salir*/, updated_at,
        state /*open|draft|merged|closed, D175*/, created_at, ready_at NULL /*sale de borrador; = created_at si nunca lo fue*/,
        merged_at NULL, closed_at NULL,
        additions int NULL, deletions int NULL, changed_files int NULL, commits int NULL)   -- D90; ventana de coste de la PR; base_branch detecta ramas de integración (D75); el comentario de coste está en reporting.pr_comments (D116)
change_request_reviews(change_request_id, external_id, state /*approved|changes_requested|commented|dismissed*/,
        by_bot bool, commit_sha NULL, submitted_at, PRIMARY KEY(change_request_id, external_id))   -- solo metadatos; rondas = commit_sha distintos con by_bot = false
change_request_checks(change_request_id, head_sha, kind /*check_suite|workflow_run*/, external_id, name,
        conclusion, attempt int, completed_at, PRIMARY KEY(change_request_id, kind, external_id, attempt))   -- con la PR: un SHA puede ser head de varias PRs   -- CI en rojo antes del merge y re-runs (D90)
work_item_events(work_item_id, external_id /*id del evento de la timeline*/, kind /*reopened*/, at,
        PRIMARY KEY(work_item_id, external_id))   -- reaperturas = count(*) de kind = reopened; la sync las reconstruye (D121)
branches(repository_id, name, created_at, PRIMARY KEY(repository_id, name))   -- del webhook create (created_at = llegada del aviso), única fuente de la creación de una rama; insertar si no existe (D122, D151)
webhook_deliveries(delivery_id PRIMARY KEY /*X-GitHub-Delivery*/, event, received_at)   -- dedupe de webhooks (D121); se olvidan a los 7 días
change_request_work_items(change_request_id, work_item_id, PRIMARY KEY(change_request_id, work_item_id))
external_refs(id, entity_type, entity_id, system, kind, external_id, meta jsonb NULL,
        UNIQUE(system, kind, external_id))
-- meta guarda datos propios del sistema externo que el dominio no necesita (opacos)
-- issues: (github, issue, '<github_id del repo>#<número>'); una issue transferida conserva su fila antigua como alias hacia el mismo work item (D118)
project_time_entries(external_id PRIMARY KEY /*id Redmine*/, project_id, charge_code_id NULL,
        person_id NULL /*por persons.redmine_user_id*/, external_user, day date,
        hours numeric(6,2), synced_at, deleted_at NULL)   -- horas de todo el proyecto (D52); la escribe catalog.syncRedmine y timesheets la lee con trackerHours, de catalog (D116)
```

## usage

```sql
channel_mappings(tool_kind, provider_raw /*'*' comodín; la entrada exacta gana; seed por migración, sin edición desde la SPA (D96)*/,
        subscription_id → pricing.subscriptions, PRIMARY KEY(tool_kind, provider_raw))
sessions(id, device_id, tool_kind, external_id, parent_external_id NULL /*sesión padre de un subagente (D109); texto, no FK: el padre puede llegar después*/,
        started_at, last_event_at,
        UNIQUE(device_id, tool_kind, external_id))   -- sin título: opt-in fuera del MVP (D80)
usage_events(
  id uuid, event_id text UNIQUE,                 -- hash determinista del contrato
  person_id, device_id, session_id, tool_kind, tool_version NULL,
  provider_raw, model_raw,                       -- suscripción y modelo canónico se resuelven al valorar y van en valuations (D117)
  occurred_at timestamptz, period char(7),       -- 'YYYY-MM' Europe/Madrid
  tok_input, tok_output, tok_cache_read, tok_cache_write_5m, tok_cache_write_1h, tok_reasoning /*0 = sin desglose, D111*/ bigint,
  reported_cost_usd numeric NULL, reported_credits numeric NULL,   -- sin escala: lo reportado, sin redondear
  ctx_repo NULL, ctx_branch NULL, ctx_path NULL /*relativa al home; agrupa lo pendiente en «Horas»*/, ctx_path_kind NULL,
  speed /*standard|fast*/ DEFAULT 'standard', parser_rev int,   -- D57, D56
  duration_ms NULL, estimated bool, ingested_at,
  initiator NULL /*agent|subagent|compaction, D89*/, effort NULL /*low|medium|high|max*/,
  context_limit int NULL /*prompt máximo que permite el harness, D107*/,
  measures_replaced_at NULL,                     -- D56: medidas sustituidas en sitio; antes/después en audit_log
  change_xid xid8 DEFAULT pg_current_xact_id())  -- D143: transacción que lo guardó o sustituyó sus medidas
-- índices: (person_id, occurred_at), (period), (ctx_repo, ctx_branch), (session_id), (change_xid, id)
-- Lista de cambios (D143): usage.changedAfter(cursor) solo devuelve usos de transacciones terminadas
-- (change_xid < pg_snapshot_xmin(pg_current_snapshot())); cada barrido guarda su cursor en su esquema.
```

## pricing

```sql
subscriptions(id, code UNIQUE, name, unit /*credits|usd*/,
        fallback_price_provider NULL /*p. ej. tensorx, github-copilot: precio si no hay coste reportado*/,
        paid_by_company bool NOT NULL DEFAULT true /*false: coste 0, solo tarifa API; Codex de terminal (D213)*/)   -- seed
subscription_unit_prices(subscription_id, unit_price_usd numeric(12,6), valid_from date,
        PRIMARY KEY(subscription_id, valid_from))   -- solo unit = credits (D81)
models(id /*anthropic/claude-sonnet-5.5*/, vendor, display_name, api_price_provider, fast_mode_multiplier numeric DEFAULT 2,
        context_window int NULL /*models.dev limit.context; último respaldo del límite efectivo de contexto (D91, D107)*/)
model_aliases(id, raw, tool_kind NULL /*NULL: cualquier herramienta; los crea así la valoración*/, model_id NULL, status /*auto|confirmed|pending|unpriced*/,
        updated_at, UNIQUE NULLS NOT DISTINCT (raw, tool_kind),
        CHECK ((status IN ('auto','confirmed')) = (model_id IS NOT NULL)))   -- D139, D140
catalog_models(provider, model_key, match_key /*clave normalizada, D139*/, model_id /*canónico*/, canonical_raw,
        canonical_declared, name, open_weights, context_window NULL, priced, last_seen_on date,
        PRIMARY KEY(provider, model_key))   -- lo que publica models.dev; índices (match_key), (model_id)
price_versions(id, provider, model_key, input, output, cache_read NULL, cache_write NULL,
        cache_write_1h NULL, reasoning NULL, over_200k jsonb NULL, tiers jsonb NULL, valid_from date /*D137*/, source_hash,
        UNIQUE(provider, model_key, valid_from))   -- repetir un snapshot del mismo día no duplica; correcciones por migración (04 § ACL de precios y tipos de cambio)
fx_rates(date PRIMARY KEY, usd_eur numeric(12,6), source /*published|carried, D137*/)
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
-- índices: (charge_code_id), (work_item_id), parcial (usage_event_id) de los sin resolver y sin congelar (red de seguridad, D150)
manual_assignments(usage_event_id PRIMARY KEY, charge_code_id NULL, work_item_id NULL,   -- al menos uno: cada parte por separado (D150)
        by_person_id, at)   -- «Horas», sin tarea
confirmed_days(person_id, day date, confirmed_at, PRIMARY KEY(person_id, day))   -- lo registra timesheets con confirmDay (D70)
resolve_cursor(id = 1, change_xid xid8, usage_event_id)   -- D143: hasta dónde ha leído attribution.resolve
```

## periods

```sql
periods(period PRIMARY KEY /*'YYYY-MM'*/, status /*open|closed*/, closed_at NULL, closed_by NULL, snapshot_version int DEFAULT 0 /*la última*/,
        reopened_at NULL, reopened_by NULL, reopen_reason NULL)   -- mes sin fila = abierto; markClosed hace upsert. El motivo de la última reapertura lo muestra Cierre de mes
                                               -- D115: la escribe solo el módulo periods (markClosed/markReopened, que llama valuation al cerrar, D193)
                                               -- bloqueo advisory `period|YYYY-MM`: exclusivo al cerrar y reabrir; compartido al revalorar, recalcular y confirmar o reabrir un día (D193)
```

## valuation

```sql
valuations(usage_event_id PRIMARY KEY, subscription_id, model_id NULL /*resueltos al valorar, D117*/, units numeric, unit /*credits|usd*/,
        cost_usd numeric(18,6), api_cost_usd numeric(18,6) NULL /*n/d*/,   -- D81: coste = créditos × precio por crédito, o USD medidos; D142
        units_method /*reported|calculated|estimated|unpriced (D144)*/, unit_price_usd NULL,
        price_version_id NULL, api_price_version_id NULL,
        fx_rate_date /*siempre un tipo published, D141*/, version int, valued_at)
pending_valuations(usage_event_id PRIMARY KEY, reason /*no_subscription|model_pending|no_price|no_unit_price|no_fx*/,
        model_alias_id NULL /*model_pending*/, since, last_tried_at)   -- D144: sin valorar y por qué; el barrido los reintenta
value_cursor(id = 1, change_xid xid8, usage_event_id)                 -- D143: hasta dónde ha leído valuation.value
period_snapshots(period, snapshot_version, adjusts_period NULL /*D55: fila de ajuste de un mes anterior*/,
        person_id, client_id NULL, project_id NULL /*sin imputar*/, charge_code_id NULL,
        work_item_id NULL, subscription_id, model_id NULL /*sin modelo*/, tool_kind,
        units, cost_usd, cost_eur, api_cost_eur NULL, events int, unpriced_events int /*D103, D195*/,
        UNIQUE NULLS NOT DISTINCT (period, snapshot_version, adjusts_period, person_id, client_id, project_id,
               charge_code_id, work_item_id, subscription_id, model_id, tool_kind))
        -- una versión por cierre (recerrar = +1); los ajustes (D194) van en el cierre que los publica
period_snapshot_hours(period, snapshot_version, client_id, project_id, charge_code_id NULL, hours numeric(10,2),
        UNIQUE NULLS NOT DISTINCT (period, snapshot_version, project_id, charge_code_id))
        -- horas de Redmine del mes por tarea congeladas al cerrar (D195), sin ajustes
```

## timesheets

El calendario laboral (D108) **no tiene tabla**: son ficheros YAML por año en `server/config/work-calendar/` que el servidor lee al arrancar.

```sql
-- «Horas» (D62): una confirmación por persona-día; una línea por tarea (D71). Materializadas (D159): se rehacen con
-- cada cambio de imputación del día abierto; confirmar/reabrir escribe el estado en la misma transacción que
-- attribution.confirmed_days (D154)
daily_timesheets(person_id, day date, status /*open|confirmed*/, confirmed_at NULL,
        uses int, unresolved int /*de la última pasada*/, refreshed_at,
        PRIMARY KEY(person_id, day))
timesheet_lines(id, person_id, day date, charge_code_id, minutes_suggested, minutes_final NULL /*múltiplo de 15*/,
        uses int, source_windows jsonb /*trozos de ventana y minutos sin redondear*/, updated_at,
        UNIQUE(person_id, day, charge_code_id))   -- lo "sin tarea" no es línea: son attributions sin resolver
time_entry_exports(id, person_id, day date, charge_code_id → catalog.charge_codes,
        hours numeric(6,2) /*lo que Redmine debe tener; 0: que no haya entrada de Forge*/,
        external_id NULL /*id Redmine, creada o adoptada*/, comments NULL /*último comentario enviado*/,
        status /*pending|sent|failed|deleted*/, error_kind NULL /*transient|rejected; solo con failed*/,
        error NULL /*motivo de Redmine*/, attempted_at NULL, sent_at NULL, updated_at,
        UNIQUE(person_id, day, charge_code_id))   -- una entrada por tarea-día; confirmar las deja pending (D160); reconciliación D70
```

## reporting

```sql
pr_comments(change_request_id PRIMARY KEY, external_comment_id, body_hash /*solo se edita si cambia*/, updated_at)   -- comentario de coste de la PR (D37, D116); única tabla que escribe reporting
```

## Vistas de lectura (`reporting`)

- `v_event_costs`: evento × imputación (partida, proyecto, cliente, work item) × valoración en EUR (base de todo): `cost_eur`/`api_cost_eur` = USD × `usd_eur` de `fx_rate_date`, 6 decimales (D142), y con `LEFT JOIN` `attribution_status` (nulo si aún no se imputó), `attribution_source`, `charge_code_id`, `project_id`, `client_id`, `work_item_id`, `work_item_source` y `frozen_at`.
- `mv_daily_person_project` (P3.2a, D200): gasto valorado por día de Madrid, persona, proyecto (nulo = sin imputar), tarea, issue y herramienta; coste, tarifa API y usos. Sin el cliente, que se toma de `projects` al leer (puede cambiar sin usos nuevos, D86). Base de Proyectos en los meses abiertos y del gasto por día en todos, salvo si el periodo incluye un mes cerrado anterior a `FORGE_LAUNCH_DATE` (D214).
- `v_change_request_costs`: coste por PR, herramienta y partida (ventana de la rama salvo ramas de integración, D75, D83, D122). Vista normal: la lee el comentario de la PR cada 15 min; se materializa si alguna lectura lo pide.
- `v_context_limits` (D107, D184): tramos de vigencia del `context_limit` visto por `(provider_raw, model_id)` (`model_id` de `valuations`, D117): un tramo empieza cuando el límite cambia y el primero vale también hacia atrás. Límite efectivo de una llamada = `coalesce(usage_events.context_limit, el tramo vigente en su occurred_at, models.context_window)`: el % de una llamada pasada no cambia al llegar un límite nuevo.
- `v_session_roots` (D109): la **sesión raíz** de cada sesión, subiendo por `parent_external_id` toda la cadena dentro del mismo dispositivo y herramienta. Si falta un padre, la última conocida es la raíz; un ciclo se corta. La usan las tres vistas siguientes y la ficha de la issue.
- `mv_call_stats` (P3.4a): una fila por llamada con su sesión raíz, su esfuerzo, su tramo entre compactaciones, el contexto, el límite efectivo y su fracción, si es del hilo principal (ni subagente ni compactación, D185), su coste y su issue. Base de las otras dos vistas y de las notas de la semana.
- `mv_session_stats` (D89, D106, D109): por **sesión raíz** (las sesiones de subagentes suman en la suya), llamadas, límite efectivo, contexto máximo y su % (`peak_context_pct`), si es **sesión con contexto alto** (`high_context`, ≥ 3 llamadas con el contexto ≥ 70 % sin compactar entre ellas) y su coste, compactaciones, % de coste en subagentes, tasa de caché (`cacheRead / contexto`), duración y coste. Solo cuentan para el contexto alto y el pico las llamadas del hilo principal (D185); el 70 % y las 3 llamadas están en la vista (cambiarlos exige una migración).
- `mv_work_units` (D88, D90, D99, D181, D182): por work item con usos (sin las borradas), tipo, estado y cierre (si es entregada lo decide quien lee, con `FORGE_LAUNCH_DATE`, D179), coste y tarifa API, llamadas, primera y última, sesiones, sesiones con contexto alto y su pico, personas, compactaciones, tasa de caché, coste en subagentes, esfuerzo dominante (el de más coste, D106), PRs (mergeadas, cerradas sin merge, rama creada → lista → primera revisión → último merge, tamaño), rondas, CI en rojo antes del merge, reaperturas, horas Forge (minutos de «Horas» repartidos por usos) y, solo si la tarea tiene una única issue, horas en Redmine y estimadas (D181). Base de Issues, de la ficha, de Equipo y de las medianas por tipo, que se calculan al leer (6 meses móviles, D183).
- **Refresco** (`reporting.refresh`, cada 5 min y al arrancar el worker): rehace `mv_call_stats`, `mv_session_stats`, `mv_work_units` y `mv_daily_person_project` en ese orden, con `REFRESH MATERIALIZED VIEW CONCURRENTLY` (cada una con su índice único), solo si cambió la huella de lo que las alimenta (usos, imputación, valoración, catálogo de GitHub, «Horas», horas de Redmine, modelos); la huella va como `config_hash` a `sweep_runs`.

Las notas de la semana, los hallazgos de Equipo y las notas de Proyectos no se guardan: se calculan al pedir el dashboard con las reglas de `11-insights.md` (D106) sobre estas vistas. La API devuelve la regla y sus cifras (`{rule, facts}`) y la SPA rellena la plantilla.

Proyectos, el informe de cliente y Cierre de mes leen los meses cerrados de `period_snapshots` (en Proyectos, el gasto por día siempre de lo vivo, D200, y sin él si el periodo incluye un mes cerrado anterior a `FORGE_LAUNCH_DATE`, D214). El resto de pantallas lee siempre las vistas vivas.

## Retención

- `usage_events`: indefinida (son metadatos y base de auditoría). Provisional (D174, pendiente del DPO): el detalle por persona se conserva 24 meses y después se anonimiza (`person_id` fuera); los agregados por cliente y proyecto se quedan. El barrido de anonimización está en el backlog.
- `attributions`/`valuations`: solo versión vigente (el histórico queda en `period_snapshots`).
- `audit_log`: indefinida.
