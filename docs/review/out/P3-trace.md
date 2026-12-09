# P3 · Trazabilidad (matrices)

Pasada P3 de `docs/review/audit-method.md`. Leyenda: ✅ cadena completa · ⚠️ cadena parcial o ambigua · ❌ eslabón ausente · — no aplica. «Hx» remite al hallazgo de la salida estructurada de esta pasada.

## (a) Decisión → arquitectura → paquete (entregable / aceptación)

| D | Arquitectura | Paquete (entregable · aceptación) | Estado |
|---|---|---|---|
| D1, D2, D23, D35, D39–D41, D46, D78, D86 | 03 (catálogo, invariantes 2–5), 05 § destino único, 07 catalog | P2.3a (catálogo, `/v1/clients`, seed interno · candidatos, archivar, 409) | ⚠️ candidatos sin tabla (H9) |
| D3, D61, D81 | 06 (tres cifras, suscripciones), 07 pricing/valuation | P2.1, P2.2 (valueEvent · tests de dominio) | ⚠️ validación mensual de unidades sin pantalla (H2) |
| D4, D80 | 04 principio 7, 03 inv. 9, 10 | P1.4/P1.5 (lista blanca · test sin `content`) | ✅ |
| D5, D43, D70, D98 | 05 algoritmo | P2.3b (resolve · tests) | ✅ |
| D6, D14, D64, D65 | 08 servicio/centro/instalación | P1.3b, P1.6, P1.7 | ✅ |
| D7, D18, D52, D68, D87 | 04 Redmine | P2.3a, P2.4a | ✅ |
| D8, D24 | 02, 10 | P1.1, P1.2 | ✅ |
| D9, D15 | 06 datos de referencia (solo models.dev) | P2.1 (solo models.dev/BCE) | ❌ fallback LiteLLM JSON y curado manual sin arquitectura ni paquete (H1) |
| D10, D63, D92 | 09 § autorización, 10 | P1.2 (roles), P3.2/P3.4 (tests de autorización) | ⚠️ ver matriz (d) |
| D11, D17, D28, D37, D38, D47, D59, D75, D83 | 04 GitHub, 05 coste por PR | P2.3c, P3.1, P3.4 (línea de referencia) | ⚠️ texto de la línea de referencia contradictorio (H25) |
| D13, D12, D16, D19, D44, D73, D94 | 01 no-objetivos | — (no requieren paquete) | ✅ |
| D20, D88, D91, D93, D99, D106 | 09 pantallas, 11 | P3.2, P3.4 | ⚠️ ver (b) y (c) |
| D21, D50, D55, D103 | 06 cierre | P3.3 | ⚠️ recordatorios duplicados P2.5/P3.3 (H4); snapshot sin horas/PR/usos sin precio (H15) |
| D100 | 06, 05 § contexto, 08 | P2.5 (`/me/context`, statusline) | ❌ cuenta atrás en Tu trabajo sin endpoint ni paquete (H3) |
| D25, D31 | 04 `since`, 08 setup | P1.7 (backfill y resumen) | ❌ resumen «N imputados / M sin tarea» antes de existir la imputación (H5) |
| D27, D69, D102, D105 | phases/README | P2.4c, P2.4d | ✅ |
| D29, D101 | 04 opencode, 06 | P1.4, P2.2 (LiteLLM coste 0) | ✅ |
| D30, D76 | 04 VS Code, 08 doctor | P1.5, P1.7 | ✅ |
| D33 | 08 statusline | P2.5 | ⚠️ contenido del toast ambiguo (H26) |
| D34, D71, D72, D84 | 05 horas sugeridas | P2.4a | ⚠️ jornada en Ajustes sin endpoint (H7) |
| D36, D82 | 09 Tu trabajo | P2.2 (hoja del mes), P2.4b, P3.4 | ⚠️ «Tus issues» sin definir (H28) |
| D42 | 09 Ajustes › Dispositivos | P2.4b | ✅ |
| D49 | 09 Informe, 06 cierre | P3.3 | ⚠️ (H15) |
| D56, D57, D60, D104, D107 | 03 contrato, 04 | P1.3a, P1.4, P1.5, P1.6, P2.4d | ⚠️ campos sin origen en VS Code (H22) |
| D58, D96 | 03, 07 channel_mappings | P1.3a, P1.3b, P2.1 | ✅ |
| D62, D85 | 05 | P2.3b, P2.4a, P2.4b | ✅ |
| D66 | 04 gitctx | P1.3b | ✅ |
| D67 | 04 campo Redmine | P2.3c (aviso) | ⚠️ aviso en «Horas» sin endpoint ni entregable SPA (H6) |
| D79 | 10, 09 Privacidad | P2.4b | ✅ |
| D86 | 03 inv. 2, 07 | P2.3a | ✅ |
| D89, D90 | 03 contrato, 04, 07 | P1.1, P1.4, P1.5, P2.3a, P2.3c, P3.1 | ⚠️ turnos en opencode/Copilot CLI (H21); sesión padre de subagentes (H20) |
| D95 | 09 navegación | P2.1 | ⚠️ perfil de Catálogo (H29) |
| D97 | 07 columnas `api_*` | — (nomenclatura) | ✅ |
| D108 | 03 kernel, 07 timesheets | P2.4a (test), P2.4d (aviso) | ⚠️ tira de Cierre y Ajustes sin entregable (H7) |

## (b) Pantalla → endpoint → vista/tabla → módulo

| Pantalla · elemento | Endpoint | Vista / tabla | Módulo | Estado |
|---|---|---|---|---|
| Menú · contadores | `GET /me` | daily_timesheets, model_aliases, device_status, credentials, sweep_runs | identity (+ lecturas) | ⚠️ contador de Catálogo a no managers (H29) |
| Tu trabajo · titular, issues, trazo, hitos, notas | `GET /dashboards/home` | mv_work_units, mv_session_stats, change_requests | reporting | ⚠️ (H24, H28) |
| Tu trabajo · «Tu gasto en <mes>» | `GET /dashboards/home` | v_event_costs, daily_timesheets | reporting | ✅ |
| Tu trabajo · cuenta atrás de cierre (D100) | — | WorkCalendar | — | ❌ (H3) |
| Tu trabajo · «Te faltan N de los 4 primeros pasos» | — | — | — | ❌ (H13) |
| Primeros pasos · instalación | `GET /me/devices` | devices, device_status | identity | ⚠️ contenido de la respuesta sin definir (H12) |
| Primeros pasos · «Tu mes» (recuperación) | — | — | — | ❌ (H13) |
| Issues | `GET /dashboards/work-items` | mv_work_units | reporting | ⚠️ (H28) |
| Ficha · cifras, sesiones, hitos | `GET /work-items/{id}/unit` | mv_work_units, mv_session_stats | reporting | ⚠️ sesión ↔ issue (H24) |
| Ficha · horas en Redmine frente a estimadas | `GET /work-items/{id}/unit` | charge_codes.estimated_hours, project_time_entries (por tarea) | — | ❌ no hay horas por issue (H14) |
| Equipo · hallazgos, vistas, por persona | `GET /dashboards/team` | mv_work_units, mv_session_stats | reporting | ⚠️ vista 5 / filtro herramienta (H27) |
| Horas · líneas, sin tarea, confirmar | `/me/timesheets…`, `/me/assign-targets` | timesheet_lines, attributions, daily_timesheets | timesheets | ⚠️ «revisión de una PR» y rama→tarea (H16); aviso D67 (H6) |
| Proyectos | `GET /dashboards/projects` | mv_daily_person_project, project_time_entries | reporting | ⚠️ enlace a informe (H8) |
| Cierre de mes | `/periods…` | periods, period_snapshots, daily_timesheets, device_status | valuation | ⚠️ contrato de «Cerrar así» (H18); tira con calendario (H7) |
| Informe de cliente | `GET /reports/clients/{id}` | period_snapshots | reporting | ❌ horas, PR y usos sin precio no están en el snapshot (H15) |
| Catálogo · Por decidir (proyectos) | `GET /redmine/candidates`, `POST/PATCH /projects` | ¿? (projects.client_id obligatorio) | catalog | ❌ (H9) |
| Catálogo · Por decidir (modelos) | `GET/PATCH /model-aliases` | model_aliases | pricing | ✅ |
| Catálogo · «Sincronizar» y hora de última sincronización | — | — | catalog | ❌ (H10) |
| Catálogo · Clientes / Proyectos / Suscripciones | `/clients`, `/projects`, `/subscriptions` | clients, projects, subscription_unit_prices | catalog, pricing | ⚠️ `/projects` sin paquete (H11) |
| Salud | `GET /admin/health`, `POST /admin/resync-requests` | device_status, resync_requests*, sweep_runs, work_items.charge_code_error, pg-boss | varios (módulo sin fijar) | ✅ |
| Ajustes · Cuenta (Redmine: usuario, clave, último envío, «Quitar») | `PUT /me/credentials/redmine` | credentials, persons, time_entry_exports | identity | ❌ sin DELETE ni nombre de usuario Redmine (H12) |
| Ajustes · «Tu ficha» (jornada, calendario) | — | YAML | — | ❌ (H7) |
| Ajustes · h1 «Forge no puede enviar tus horas» | — | time_entry_exports.status | — | ❌ sin regla en 11 (H17) |
| Ajustes · Dispositivos | `GET/DELETE /me/devices` | devices, device_status | identity | ⚠️ (H12) |
| Ajustes · Privacidad (evento de ejemplo) | estático | — | web | ⚠️ ejemplo desfasado (H23) |
| Statusline / `forge status` | `GET /me/context` + estado local | v_event_costs, attributions | sin fijar | ✅ |
| Toast opencode | `forge context --json` | caché local | CLI | ⚠️ (H26) |
| Comentario PR | job `reporting.prComment` | mv_change_request_costs, mv_work_units | reporting | ⚠️ (H25) |
| (sin pantalla) `GET /charge-codes`, `GET /work-items?q` | — | — | catalog | ❌ sin consumidor ni paquete (H11) |
| (sin pantalla) `GET /change-requests/cost` | plan B Action | mv_change_request_costs | reporting | ⚠️ rol «todos» sin JWT de persona (H30) |

## (c) Cifra o regla visible → campo del contrato → harness

| Cifra / regla | Campo(s) | Claude Code | Copilot CLI | Copilot VS Code | opencode | Estado |
|---|---|---|---|---|---|---|
| Coste (todas las pantallas) | tokens, reported.*, model, provider | tokens (costUsd: ¿null o valor? H23) | nano AIU → credits | nano AIU → credits | cost | ⚠️ (H23) |
| Fecha / día de un uso | occurredAt | `timestamp` | `created_at` | ❌ sin origen (start/end del span) | `time.completed` | ❌ (H22) |
| Versión en uso | tool.version | `version` | ❌ | ❌ | ❌ (`session_v2.version` sin mapear) | ⚠️ (H22) |
| Sesión, sesión con contexto alto, duración | session.externalId | sessionId | session_id | chat_session_id (¿subagente?) | session_id (hijas = otra sesión) | ❌ sin sesión padre (H20) |
| Turnos (R3, ficha, Equipo) | initiator = user | ✅ (nulo en `-p`) | ⚠️ aproximado (research) | ✅ | ⚠️ filas `user` no humanas (research) | ⚠️ (H21) |
| Compactaciones (R2, H4) | initiator = compaction | ✅ model-calls | ✅ | ✅ salvo inline | ✅ código / ⚠️ sin datos | ⚠️ (H21) |
| Esfuerzo (R3, H2, vista 4) | effort | ✅ | ✅ | ⚠️ | ✅ variant | ✅ (nulos ignorados) |
| % de contexto (R1, trazo) | tokens + contextLimit | models.dev | aprendido / models.dev | max_prompt_tokens | models.dev | ✅ |
| Caché (R4) | cacheRead | ✅ | ✅ | ✅ (sin cacheWrite) | ✅ | ✅ |
| Subagentes (% coste) | initiator = subagent | ✅ | ✅ | ✅ | ✅ (pero en otra sesión, H20) | ⚠️ |
| Peso en el coste de R1/R4 | sesión × issue | — | — | — | — | ⚠️ sesión que cruza issues (H24) |
| Statusline `▲ contexto` | JSON de statusline | ✅ (research:122) | — | — | toast ¿? (H26) | ⚠️ |
| Statusline `◆ #tarea hoy €` | `/me/context` | ✅ | — | — | toast | ✅ |
| Comentario PR · lo normal | mv_work_units | — | — | — | — | ⚠️ (H25) |
| Horas en Redmine de una issue | project_time_entries (por tarea) | — | — | — | — | ❌ (H14) |
| «Por tu revisión de la PR #312» | — (no hay login GitHub, D83) | — | — | — | — | ❌ (H16) |
| Usos sin precio en un mes cerrado | period_snapshots | — | — | — | — | ❌ (H15) |
| Importe de un proyecto Redmine sin cliente | — | — | — | — | — | ❌ (H9) |

## (d) Endpoint → rol → ámbito (D10, D63, D92)

| Endpoint | Rol (09) | Ámbito esperado | Consumidor | Estado |
|---|---|---|---|---|
| `POST /ingest/events`, `GET /ingest/channels` | dispositivo | propio (`deviceId` de la persona) | daemon | ✅ |
| `POST /devices`, heartbeat, `GET/DELETE /me/devices` | persona | propio | CLI, Ajustes, Primeros pasos | ✅ |
| `GET /me/context` | dispositivo | propio | daemon | ✅ |
| `GET /me`, `PUT /me/credentials/redmine` | persona | propio; contador de Salud solo manager | SPA | ⚠️ contador de Catálogo (H29); sin DELETE (H12) |
| `/me/timesheets…`, `/me/assign-targets`, `/me/active-context` | persona | propio | Horas, `forge use`? | ⚠️ (H11) |
| `GET/POST/PATCH /clients`, `/projects`, `GET /charge-codes`, `GET /work-items`, `GET /redmine/candidates` | lectura todos · escritura manager | agregado | Catálogo (manager) | ⚠️ Catálogo oculto a no managers (H29) |
| `/model-aliases`, `/subscriptions` | manager | — | Catálogo | ✅ |
| `/periods…` | manager | — | Cierre | ✅ |
| `GET /dashboards/home?personId` | persona; `personId` manager | propio / cualquiera (D92) | Tu trabajo | ✅ |
| `GET /dashboards/projects` | todos; por persona manager | agregado (D10) | Proyectos | ⚠️ enlace a informe (H8) |
| `GET /dashboards/team?personId` | todos; persona manager | agregado sin nombres (D92) | Equipo | ✅ |
| `GET /dashboards/work-items`, `GET /work-items/{id}/unit` | persona / manager | «Otra persona» (D92) | Issues, ficha | ✅ |
| `GET /reports/clients/{id}` | manager | — | Informe (enlazado desde Proyectos, todos) | ❌ (H8) |
| `GET /change-requests/cost` | todos | agregado sin nombres | Action plan B | ⚠️ (H30) |
| `POST /webhooks/github` | GitHub (HMAC) | — | GitHub | ✅ |
| `/install.sh`, `/install.ps1`, `/downloads/*`, `/cli/versions`, `/healthz` | público | — | instalador | ✅ |
| `GET /admin/health`, `POST /admin/resync-requests` | manager | todo | Salud | ✅ |
