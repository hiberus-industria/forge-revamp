# P4 · Ejecutabilidad por paquete

Pasada P4 del método (`docs/review/audit-method.md`). Simulación: un agente nuevo que solo lee `AGENTS.md`, `docs/progress.md` y lo que pone en el «Lee» de su paquete. Orden del grafo de `docs/phases/README.md`.

Columnas: (1) «Lee» suficiente · (2) sin dependencias de paquetes posteriores o de la otra pista · (3) aceptación verificable · (4) cabe en una sesión · (6) prerrequisitos externos en *Dudas abiertas*. ✓ = sin problema · ⚠ = hallazgo (ids F-n en la salida estructurada) · — = no aplica.

| Paquete | (1) Lee | (2) Dependencias | (3) Aceptación | (4) Tamaño | (6) Externos | Notas / hallazgos |
|---|---|---|---|---|---|---|
| P1.1 | ⚠ | ✓ | ✓ | ✓ | ✓ | openapi con `/v1/ingest/events` y `/v1/me` sin 09 en «Lee» (forma de respuesta, RFC 9457) |
| P1.2 | ✓ | ✓ | ✓ | ✓ | ⚠ | despliegue: SSH desde Actions, GHCR, ruta en el proxy inverso y TLS no están en Dudas |
| P1.3a | ⚠ | ⚠ | ✓ | ✓ | ✓ | sustitución por `parserRev` «auditada» en `audit_log` (esquema `valuation`, P2.2); origen de `minCliVersion` sin definir; rate limit de ingesta sin paquete |
| P1.3b | ✓ | ✓ | ✓ | ✓ | ✓ | cómo conoce el CLI la URL del servidor y el issuer/cliente de Keycloak, sin definir |
| P1.4 | ⚠ | ✓ | ✓ | ⚠ | ✓ | falta 08 § Centro Forge (`collector_state`, `config.toml`); ejecutor D104 + 2 recolectores + resync + debug: demasiado para una sesión |
| P1.5 | ⚠ | ✓ | ✓ | ✓ | ⚠ | comprobación (c) asignada a P1.5 en la fase y a P1.6 en Dudas; principio 7 citado sin § Principios en «Lee» |
| P1.6 | ⚠ | ⚠ | ⚠ | ✓ | ⚠ | formato de petición de relectura y su confirmación sin definir (servidor en P2.4d); `forge update` necesita `/downloads` y GoReleaser (P1.7); aceptación manual en Windows/macOS/WSL sin procedimiento |
| P1.7 | ⚠ | ✓ | ✓ | ✓ | ✓ | comprobaciones de `doctor` cuyo detalle está en 04; nadie envía `doctor` en el heartbeat; `forge doctor --fix` sin paquete |
| P2.1 | ⚠ | ⚠ | ✓ | ⚠ | ✓ | falta `tokens.md` (§ Para shadcn/ui (P2.1)); contadores del menú sin datos hasta P2.4a–P2.4d; coincidencia de alias y escritura de `usage_events.model_id` sin definir; SPA base + módulo pricing + 2 ACL: demasiado |
| P2.2 | ⚠ | ⚠ | ✓ | ✓ | ✓ | `v_event_costs` une imputación (P2.3b); hoja «Tu gasto» sin `DESIGN.md`/visual-direction en «Lee» |
| P2.3a | ⚠ | ✓ | ✓ | ✓ | ✓ | sin endpoint para dar de alta un proyecto con su cliente; `project_time_entries` en el esquema `timesheets`, la escribe `catalog`; `DESIGN.md` falta |
| P2.3b | ✓ | ⚠ | ✓ | ✓ | ✓ | respetar periodos cerrados exige `valuation.isClosed`: ciclo attribution ↔ valuation |
| P2.3c | ⚠ | ✓ | ⚠ | ✓ | ✓ | «05 § resolución tardía» no existe; «genera aviso» no se puede comprobar en el paquete |
| P2.4a | ✓ | ✓ | ✓ | ⚠ | ✓ | módulo timesheets + calendario + exportación con reconciliación + API: demasiado |
| P2.4b | ✓ | ⚠ | ✓ | ✓ | ✓ | la SPA necesita backend que no asigna ningún paquete (issues con sesiones en `/dashboards/home`, titular, contadores en `/me`, calendario en Ajustes) |
| P2.4c | ✓ | ⚠ | ✓ | ✓ | ✓ | el paso «recuperación del mes» no tiene señal: el heartbeat no informa del fin del backfill |
| P2.4d | ✓ | ✓ | ✓ | ✓ | ✓ | taxonomía de «pendientes por motivo» sin definir |
| P2.5 | ⚠ | ✓ | ✓ | ✓ | ✓ | falta 09 (assign-targets, active-context, timesheets); los recordatorios desde el día 25 están duplicados con P3.3 |
| P3.1 | ✓ | ✓ | ✓ | ✓ (límite) | ✓ | — |
| P3.2 | ⚠ | ⚠ | ✓ | ✓ | ✓ | los meses cerrados se leen de `period_snapshots` (P3.3, en paralelo y sin dependencia declarada); faltan 11 § 2 y § 3 |
| P3.3 | ⚠ | ⚠ | ✓ | ✓ | ✓ | nadie fija `late_for_closed_period` (usage no puede consultar valuation); faltan `DESIGN.md`, visual-direction y 11 |
| P3.4 | ✓ | ✓ | ✓ | ⚠ | ✓ | «tras el despliegue de Forge» sin fecha configurada; horas Redmine por issue cuando solo hay horas por tarea; 2 MV + API + 3 pantallas + 5 reglas: demasiado |

## (5) Arquitectura que no construye ningún paquete

- Rate limit por dispositivo en la ingesta (`10-cross-cutting.md:13`).
- `forge doctor --fix` (`08-cli.md:17`).
- Envío de los resultados de `doctor` en el heartbeat (`08-cli.md:17`, `07-data-model.md:19`).
- Escritura de `/projects` (alta de un proyecto Redmine con su cliente), `GET /charge-codes` y `GET /work-items?q` (`09-api-spa.md:15`).
- Escritura de `late_for_closed_period` (`07-data-model.md:81`).
- Origen y configuración de `minCliVersion` y `latestCliVersion` (`08-cli.md:102`).
