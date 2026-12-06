# F4 · Integraciones Redmine y GitHub

Resultado: catálogo prerrellenado desde Redmine, "Mi día" con envío de horas a Redmine y tareas sugeridas, issues/ramas/PRs enlazadas, campo Redmine en GitHub Projects y comentario de coste en cada PR.

## P4.1 · Redmine: catálogo y horas — M

**Objetivo:** Redmine como fuente de partidas y destino de horas, con la clave personal de cada uno.
**Lee:** `AGENTS.md`, `04-acl.md` (§ principios, § Redmine), `07-datos.md` (§ credentials, timesheets), `05-atribucion.md` (§ "Mi día", § horas), `09-api-spa.md` (§ Mi día), decisiones D7, D18, D23, D34, D41, D62.
**Entregables:**
- `integrations/redmine` (client + translator + fixtures) implementando `ChargeCodeSource` y `TimeEntrySink`.
- `PUT /v1/me/credentials/redmine` (cifrado) + paso opcional en `forge setup`.
- `GET /v1/redmine/candidates` → prerrelleno de catálogo (manager asigna cliente); job `catalog.syncRedmine` (partidas abiertas/cerradas y **horas de todo el proyecto** en `project_time_entries`, con la clave de cualquier miembro, D52). (verificado: la clave de un miembro ve las horas de todos).
- `timesheets`: exportación idempotente de los días confirmados a Redmine (`TimeEntrySink`), aviso de jornada con horas ya imputadas, tareas sugeridas desde las asignadas en Redmine; `forge setup`/`forge folders` preseleccionan los proyectos de la persona en Redmine.
- En "Mi día" (SPA y TUI) se activa "Confirmar día **y enviar horas a Redmine**".
**Aceptación:** test de ACL con fixtures; exportar dos veces no duplica entradas; proyecto sin ningún miembro con clave → "horas no disponibles".
**Fuera de alcance:** GitHub.

## P4.2 · GitHub App: work items, ramas y campo Redmine — M

**Objetivo:** cerrar la cadena rama → issue → partida (D46-D48).
**Lee:** `AGENTS.md`, `04-acl.md` (§ GitHub, sincronización del campo), `05-atribucion.md` (§ algoritmo paso 2), ADR-10.
**Entregables:**
- `integrations/github` (Octokit + GraphQL): auth de App, webhooks con HMAC (`issues`, `pull_request`, `create`, `projects_v2_item`), traductores con fixtures.
- Sync de `WorkItem`, ramas vinculadas (`linkedBranches`), `ChangeRequest` + issues de cierre.
- `ChargeCodeFieldSync`: opciones del single-select "Redmine" = partidas del proyecto, **enviando lista completa con `id`**; lectura del valor por issue → `WorkItem.chargeCodeId` → `attribution.recompute`.
- Config por proyecto Forge: qué GitHub Project y campo usar.
- `forge branch` (buscador de issues → rama vinculada vía `gh issue develop` o API del servidor).
**Aceptación:** test de ACL: actualizar opciones conserva los `id` existentes; cambiar el campo de una issue en GitHub recalcula la imputación de sus consumos; rama creada con `forge branch` aparece vinculada en la issue.
**Fuera de alcance:** comentario en PR.

## P4.3 · Coste por PR — S

**Objetivo:** comentario de coste en cada PR con desglose por rol (D37, D38).
**Lee:** `AGENTS.md`, `05-atribucion.md` (§ coste por PR), `07-datos.md` (§ vistas de lectura).
**Entregables:**
- Vista `mv_change_request_costs`; `GET /v1/change-requests/{repo}/{n}/cost`.
- Job `reporting.prComment` con debounce 15 min y actualización final al merge; upsert por marcador `<!-- forge:pr-cost -->`.
**Aceptación:** test: dos actualizaciones generan un solo comentario editado; roles Desarrollo/QA/Revisión correctos; el comentario no contiene nombres de personas (D59).
**Fuera de alcance:** checks de GitHub, avisos de rama sin issue.
