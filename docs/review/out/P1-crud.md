# P1 · Matriz CRUD por entidad

Fuente: `docs/architecture/07-data-model.md` (41 tablas en 7 esquemas + 6 vistas de `reporting`) y `docs/architecture/03-domain.md` (agregados por módulo). Para cada tabla: actor · vía (módulo + endpoint/job/función) · paquete. `—` = no aplica, con su justificación. **HUECO** = celda vacía sin justificación (genera hallazgo, id `P1-xx` al final).

Actores: persona, manager, dispositivo (CLI/daemon), job (pg-boss), webhook (GitHub), seed/migración, login (middleware JWT).

## identity

| Tabla | Crear | Leer | Actualizar | Borrar / archivar |
|---|---|---|---|---|
| `persons` | login · middleware JWT → `identity` (alta en primer acceso) · P1.2 | persona · `GET /v1/me` · P1.2; todos los módulos vía `getPerson` | login (email, nombre) · P1.2; `redmine_user_id`: persona · `PUT /v1/me/credentials/redmine` · P2.3a (escribe `integrations/redmine` sobre `identity`: propietario ambiguo, P1-01) | **HUECO** `deactivated_at`: ningún actor, endpoint ni paquete (P1-08) |
| `devices` | persona · `forge login`/`setup` → `POST /v1/devices` · P1.3a/P1.3b (sin idempotencia por máquina, P1-17) | persona · `GET /v1/me/devices` · P1.3a; manager · `/admin/health` · P2.4d | dispositivo · heartbeat (`cli_version`, `last_seen_at`) · P1.3a (duplica `device_status`, P1-17) | persona · `DELETE /v1/me/devices/{id}` (`revoked_at`) · P1.3a. Manager: **HUECO** (dispositivo de quien se va, P1-08) |
| `device_status` | dispositivo · `POST /v1/devices/heartbeat` (upsert) · P1.3a | persona · Ajustes › Dispositivos · P2.4b; manager · `/admin/health` · P2.4d; `GET /me` contadores · P2.1/P2.4b | dispositivo · heartbeat · P1.3a | — (1 fila por dispositivo; queda con el dispositivo revocado) |
| `resync_requests` | manager · `POST /v1/admin/resync-requests` · P2.4d | manager · `/admin/health` · P2.4d | — (inmutable) | — (sin cancelar; aceptable: se cierra cuando todos confirman) |
| `resync_request_devices` | job/servicio en `POST /admin/resync-requests` · P2.4d | dispositivo · respuesta del heartbeat · P1.3a/P2.4d | dispositivo · heartbeat (`delivered_at`, `done_at`) · P2.4d/P1.6 | — |
| `credentials` | persona · `PUT /v1/me/credentials/redmine` (SPA y `forge setup`) · P2.3a | job · `catalog.syncRedmine`, `timesheets.export` · P2.3a/P2.4a; `GET /me` (falta de clave) | persona · mismo `PUT` · P2.3a; rotación `key_version`: **HUECO** (sin proceso ni paquete; P5/P7) | **HUECO** «Quitar» en Ajustes sin endpoint (P1-09) |

## catalog

| Tabla | Crear | Leer | Actualizar | Borrar / archivar |
|---|---|---|---|---|
| `clients` | manager · `POST /v1/clients` · P2.3a; seed cliente interno · P2.3a | todos · `GET /v1/clients` · P2.3a | manager · `PATCH /v1/clients` (nombre) · P2.3a | manager · `PATCH` archivar/recuperar · P2.3a (interno no; con proyectos no) |
| `projects` | manager · «Por decidir» → asignar cliente a candidato Redmine · vía `/projects` **sin verbo ni paquete** (P1-04) | todos · `/projects` (verbo sin definir), dashboards · P3.2 | **HUECO** cambio de cliente, nombre/alias (sync o manager) (P1-04) | **HUECO** `archived_at`: sin actor ni paquete (P1-04) |
| candidatos Redmine (sin tabla) | job `catalog.syncRedmine` · P2.3a → **¿dónde se guardan?** (P1-03) | manager · `GET /v1/redmine/candidates` · P2.3a; `GET /me` contador | — | al asignarles cliente |
| `repositories` | «al aparecer en un work item o en un uso»: catalog (sync GitHub) · P2.3c **y** usage (ingesta) → escritura cruzada (P1-01) | attribution (rama → issue) · P2.3b; reporting | `default_branch`: **HUECO** sin escritor ni paquete (P1-12) | — (aceptable; repos renombrados/borrados: P7) |
| `project_members` | job `catalog.syncRedmine` · P2.3a | timesheets (selector «Horas»), elección de clave (D52) · P2.3a/P2.4a | job `syncRedmine` (`person_id`, `synced_at`) · P2.3a | **HUECO** miembros dados de baja en Redmine (P1-11) |
| `charge_codes` | job `catalog.syncRedmine` · P2.3a | todos · `GET /v1/charge-codes`, `/me/assign-targets` · P2.4a (`/charge-codes` sin paquete, P1-04) | job `syncRedmine` (estado, asignado, horas estimadas) · P2.3a | `status=closed` · P2.3a. Tarea borrada o movida de proyecto: **HUECO** (P1-11) |
| `work_items` | webhook `issues` + sync GitHub · P2.3c; alta manual para tests · P2.3a | todos · `GET /v1/work-items`, `/dashboards/work-items`, `/work-items/{id}/unit` · P3.4; attribution · P2.3b | webhook/sync (tipo, etiquetas, cierre, reaperturas, `charge_code_id`, `charge_code_error`) · P2.3c | — issue borrada/transferida: no tratado (P7). Sin clave única natural (P1-13) |
| `work_item_branches` | sync `linkedBranches` · P2.3c; `source=name_hint`: **¿quién la escribe?** (P1-13) | attribution paso A.3 · P2.3b; ramas de integración · P3.1 | `created_at` desde webhook `create` · P2.3c | **HUECO** rama desvinculada en GitHub; sin PK (P1-13) |
| ramas (sin tabla) | webhook `create` · P2.3c/P3.1 → **sin tabla donde guardar la creación de una rama sin issue ni PR** (P1-14) | coste por PR (ventana desde la creación de la rama) · P3.1 | — | — |
| `change_requests` | webhook `pull_request` + sync · P3.1 | `mv_change_request_costs`, `GET /change-requests/cost` · P3.1; `mv_work_units` · P3.4 | webhook (estado, fechas, tamaño) · P3.1; `cost_comment_id`: `reporting.prComment` → escritura cruzada (P1-01) | — (PRs no se borran) |
| `change_request_reviews` | webhook `pull_request_review` / sync · P3.1 | `mv_work_units` (rondas) · P3.4 | webhook (estado `dismissed`) · P3.1 | — |
| `change_request_checks` | webhook `check_suite`/`workflow_run` · P3.1 | `mv_work_units` (CI en rojo) · P3.4 | — (cada intento es fila) | — . PK sin `change_request_id` (P1-19) |
| `change_request_work_items` | sync `closingIssuesReferences` · P3.1 | coste por PR · P3.1; ficha · P3.4 | **HUECO** sin PK; issue quitada del cierre (P1-13) | **HUECO** (P1-13) |
| `external_refs` | catalog (sync Redmine y GitHub) · P2.3a/P2.3c | catalog (búsqueda `ExternalRef(redmine, issue, id)`) · P2.3c; UI «#4902» · P2.4b | — (opaca) | — |

## usage

| Tabla | Crear | Leer | Actualizar | Borrar / archivar |
|---|---|---|---|---|
| `channel_mappings` | seed por migración · P1.3a | dispositivo · `GET /v1/ingest/channels` · P1.3a; ingesta · P1.3a | migración (D96, sin SPA: justificado) | migración |
| `sessions` | dispositivo · `POST /v1/ingest/events` · P1.3a | `mv_session_stats` · P3.4 | ingesta (`last_event_at`) · P1.3a | — (retención indefinida implícita) |
| `usage_events` | dispositivo · `POST /v1/ingest/events` · P1.3a | todo (`v_event_costs` · P2.2, attribution · P2.3b, timesheets · P2.4a, vistas · P3.x) | `parserRev` mayor → medidas (D56) · P1.3a; `model_id` / `subscription_id`: **contradicción con inmutable** (P1-06); `late_for_closed_period`: necesita `periods` de valuation (P1-02) | — (inmutable, retención indefinida) |

## pricing

| Tabla | Crear | Leer | Actualizar | Borrar / archivar |
|---|---|---|---|---|
| `subscriptions` | seed · P1.3a | manager · `GET /v1/subscriptions` · P2.1; usage (channel_mappings), valuation · P2.2 | seed/migración (justificado: «rara vez», 06) | — |
| `subscription_unit_prices` | seed · P2.1; manager · `POST /v1/subscriptions/{id}/unit-prices` · P2.1 | valuation `unitPriceAt` · P2.2 | — (versión nueva). Misma `valid_from` dos veces: sin definir (P1-18) | **HUECO** corregir un precio mal metido (P1-18) |
| `models` | job `pricing.snapshot` (models.dev) · P2.1 — regla de creación sin definir (P1-15) | pricing/valuation · P2.2; `v_context_limits` · P3.4 | job `pricing.snapshot` (`context_window`) · P2.1; `api_price_provider`, `fast_mode_multiplier`: **HUECO** (P1-15) | — |
| `model_aliases` | pricing `ModelResolver` al ingerir/valorar (auto/pending) · P2.1 | manager · `GET /v1/model-aliases?status=pending` · P2.1; checklist cierre · P3.3 | manager · `PATCH /v1/model-aliases/{id}` · P2.1 | — |
| `price_versions` | job `pricing.snapshot` + carga inicial · P2.1 (sin clave única, P1-16) | valuation `priceAt` · P2.2 | **HUECO** «se corrige a mano» sin vía (P1-16) | — |
| `fx_rates` | job `pricing.snapshot` (BCE) + carga inicial + relleno · P2.1 | valuation `fxAt` · P2.2 | — (PK fecha) | — |

## attribution

| Tabla | Crear | Leer | Actualizar | Borrar / archivar |
|---|---|---|---|---|
| `active_contexts` | persona · `POST /v1/me/active-context` (SPA/`forge use`) · P2.4a/P2.5 — sin agregado en 03 (P1-10) | attribution `resolve` · P2.3b; `GET /me/context` · P2.5 | persona · `DELETE /v1/me/active-context` (`ends_at`) · P2.4a | `ends_at` (cierre lógico) |
| `attributions` | job `attribution.resolve` · P2.3b | `v_event_costs` · P2.2; timesheets · P2.4a; vistas · P3.x | job `attribution.recompute`; `confirmDay`/`reopenDay` (`frozen_at`) · P2.3b/P2.4a | — (solo versión vigente) |
| `sweep_runs` (attribution) | job `attribution.resolve` · P2.4d | manager · `/admin/health` · P2.4d | mismo job · P2.4d | — |
| `manual_assignments` | persona · `POST /v1/me/timesheets/{date}/assign` → `attribution.assign` · P2.4a | `resolve` · P2.3b | mismo endpoint (reasignar, PK por uso) · P2.4a | **HUECO** deshacer una asignación (P1-20) |
| `confirmed_days` | `timesheets` → `confirmDay` · P2.3b/P2.4a | attribution (congelado) · P2.3b | — | `reopenDay` · P2.4a. Duplica `daily_timesheets` (P1-07) |

## valuation

| Tabla | Crear | Leer | Actualizar | Borrar / archivar |
|---|---|---|---|---|
| `valuations` | job `valuation.value` · P2.2 | `v_event_costs` · P2.2 | job `valuation.value` (revalorar abiertos) · P2.2 | — (solo versión vigente) |
| `periods` | **HUECO** quién crea la fila de un mes (P1-21) | manager · `GET /v1/periods` · P3.3; attribution/usage/timesheets (`isClosed`) (dependencia cíclica, P1-02) | manager · `POST /periods/{p}/close` / `reopen` · P3.3 | — |
| `period_snapshots` | `closePeriod` · P3.3 | informe cliente, Cierre, Proyectos de meses cerrados · P3.3/P3.2 — faltan columnas (P1-05) | — (versión nueva) | — . Sin clave única (P1-13) |
| `audit_log` | valuation (cierres) · P3.3; **y** pricing, catalog, identity, usage (escrituras cruzadas, P1-01) | **HUECO** ningún lector/pantalla (reapertura «con motivo» en Cierre, 09:59) | — | — (indefinida) |
| `sweep_runs` (valuation) | job `valuation.value` · P2.4d | `/admin/health` · P2.4d | mismo job | — |

## timesheets

| Tabla | Crear | Leer | Actualizar | Borrar / archivar |
|---|---|---|---|---|
| `daily_timesheets` | **¿al leer, al confirmar?** (P1-07) | persona · `GET /v1/me/timesheets?from&to` · P2.4a | persona · `confirm`/`reopen` · P2.4a | — |
| `timesheet_lines` | **¿al leer el día?** `lineId` exige persistir antes de `PATCH` (P1-07) | persona · `GET /v1/me/timesheets/{date}` · P2.4a | persona · `PATCH …/lines/{lineId}` (`minutes_final`) · P2.4a | **HUECO** línea que se queda sin usos tras asignar/recalcular (P1-07) |
| `time_entry_exports` | job `timesheets.export` · P2.4a | Ajustes › Cuenta («último envío») · P2.4b | job (`sent/failed/deleted`) · P2.4a; pendientes sin clave: **HUECO** disparador (P1-22) | `status=deleted` · P2.4a |
| `project_time_entries` | job `catalog.syncRedmine` · P2.3a → escribe en esquema `timesheets` (P1-01) | Proyectos · P3.2; ficha (horas Redmine) · P3.4; informe · P3.3 | mismo job (upsert por id) · P2.3a | `deleted_at` · P2.3a |

## Vistas de `reporting` (solo lectura)

| Vista | Escritor | Lector | Paquete |
|---|---|---|---|
| `v_event_costs` | — | dashboards, informe | P2.2 |
| `mv_daily_person_project` | `reporting.refresh` | Proyectos | P3.2 |
| `mv_change_request_costs` | `reporting.refresh` | coste por PR, comentario | P3.1 |
| `v_context_limits` | — | `mv_session_stats` | P3.4 |
| `mv_session_stats` | `reporting.refresh` | ficha, Equipo, notas | P3.4 |
| `mv_work_units` | `reporting.refresh` | Issues, ficha, Equipo — «horas» por work item sin fuente (P1-23) | P3.4 |

## Agregados de `03-domain.md` ↔ tablas

| Módulo | Agregado | Tabla(s) | Observación |
|---|---|---|---|
| identity | `Person` (con `Device[]`) | `persons`, `devices`, `credentials` | `DeviceStatus`, `ResyncRequest` sin agregado (tablas de identity sin modelo de dominio; aceptable como lectura) |
| catalog | `Client`, `Project`, `ChargeCode`, `WorkItem`, `ChangeRequest`, `Repository` | `clients`, `projects`, `charge_codes`, `work_items` (+`work_item_branches`), `change_requests` (+reviews, checks, work_items), `repositories`, `external_refs`, `project_members` | candidatos Redmine sin tabla (P1-03); ramas sin issue sin tabla (P1-14) |
| usage | `UsageEvent`, `Session` | `usage_events`, `sessions`, `channel_mappings` | `model_id`/`subscription_id` derivados (P1-06) |
| pricing | `Model`, `PriceList`, `FxRate`, `Subscription` (+`UnitPrice[]`) | `models`, `model_aliases`, `price_versions`, `fx_rates`, `subscriptions`, `subscription_unit_prices` | — |
| attribution | `Attribution`, `ManualAssignment` | `attributions`, `manual_assignments`, `confirmed_days`, `sweep_runs` | **`active_contexts` sin agregado ni operación pública** (P1-10) |
| valuation | `Valuation`, `Period` | `valuations`, `periods`, `period_snapshots`, `audit_log`, `sweep_runs` | `audit_log` compartido por varios módulos (P1-01) |
| timesheets | `DailyTimesheet`, `TimeEntry` | `daily_timesheets`, `timesheet_lines`, `time_entry_exports` | `project_time_entries` sin agregado, escrito por catalog (P1-01) |
| shared/kernel | `WorkCalendar` | — (YAML, D108) | justificado |
| reporting | read models (`WorkUnitView`, `Observation`) | vistas | no se guardan (07:165), justificado |

## Hallazgos

| Id | Entidad | Resumen |
|---|---|---|
| P1-01 | propiedad de esquemas | Escrituras cruzadas: `repositories` desde usage, `change_requests.cost_comment_id` desde reporting, `project_time_entries` desde catalog, `audit_log` desde todos, `persons.redmine_user_id`/`credentials` desde la integración Redmine de catalog |
| P1-02 | `periods` / dependencias | attribution y usage necesitan saber si un periodo está cerrado → ciclo con valuation |
| P1-03 | candidatos Redmine | sin tabla; contador y «N € sin cliente» sin fuente |
| P1-04 | `projects` | alta, edición, archivo sin endpoint ni paquete; `/projects`, `/charge-codes`, `/work-items` sin paquete |
| P1-05 | `period_snapshots` | faltan horas, PR y usos sin precio para el informe de un mes cerrado |
| P1-06 | `usage_events` | `model_id`/`subscription_id` en un evento inmutable |
| P1-07 | `daily_timesheets`/`timesheet_lines`/`confirmed_days` | ciclo de vida de líneas y día sin definir; confirmación duplicada |
| P1-08 | `persons`/`devices` | baja de persona y revocación por manager sin vía |
| P1-09 | `credentials` | «Quitar» sin endpoint |
| P1-10 | `active_contexts` | sin agregado ni operación pública en attribution |
| P1-11 | `charge_codes`/`project_members` | bajas y movimientos en Redmine sin tratar |
| P1-12 | `repositories.default_branch` | sin escritor |
| P1-13 | claves | `work_items`, `change_requests`, `work_item_branches`, `change_request_work_items`, `period_snapshots` sin clave única |
| P1-14 | ramas | sin tabla para la creación de rama (`create`) sin issue/PR |
| P1-15 | `models` | regla de alta y de `api_price_provider` sin definir |
| P1-16 | `price_versions` | corrección manual sin vía; sin clave única |
| P1-17 | `devices` | re-login crea dispositivos duplicados; `last_seen_at`/`cli_version` duplicados con `device_status` |
| P1-18 | `subscription_unit_prices` | corregir/duplicar `valid_from` sin definir |
| P1-19 | `change_request_checks` | PK sin `change_request_id` |
| P1-20 | `manual_assignments` | deshacer asignación sin vía |
| P1-21 | `periods` | quién crea la fila del mes |
| P1-22 | `time_entry_exports` | pendientes sin clave: sin disparador al añadir la clave |
| P1-23 | `mv_work_units` | horas por work item sin fuente (horas y estimación son por tarea) |
