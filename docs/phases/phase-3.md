# F3 · Integraciones, decisión y cierre

Resultado: issues, ramas y PRs de GitHub enlazadas con su tarea Redmine y coste en cada PR; dashboards de decisión; cierre mensual con snapshot e informe por cliente. **Los tres paquetes son independientes** y pueden hacerse en paralelo.

## P3.1 · GitHub: issues, ramas, campo Redmine y coste en PR

**Objetivo:** cerrar la cadena rama → issue → tarea y publicar el coste de cada PR (D37, D38, D46, D47, D67).
**Lee:** `AGENTS.md`, `04-acl.md` (§ GitHub), `05-attribution.md` (§ algoritmo paso 2, § coste por PR), `07-data-model.md` (§ vistas de lectura), ADR-10.
**Entregables:**
- `integrations/github` (Octokit + GraphQL): auth de App, webhooks con HMAC (`issues`, `pull_request`, `create`, `projects_v2_item`), traductores con fixtures.
- Sync de `WorkItem`, ramas vinculadas (`linkedBranches`), `ChangeRequest` + issues de cierre.
- Lectura del campo numérico "Redmine" (D67) → validación contra el catálogo → `WorkItem.chargeCodeId` → `attribution.recompute`; valor inválido → aviso en "Mi día" de quien trabajó en la issue y en `/admin/health`.
- Vista `mv_change_request_costs`, `GET /v1/change-requests/{repo}/{n}/cost`, job `reporting.prComment` (debounce 15 min, final al merge, upsert por marcador `<!-- forge:pr-cost -->`).
**Aceptación:** tests: cambiar el campo de una issue recalcula la imputación de sus consumos; un id inexistente o de una tarea cerrada genera aviso y no imputa; dos actualizaciones de PR generan un solo comentario editado; roles Desarrollo/QA/Revisión correctos; el comentario no contiene nombres (D59).
**Fuera de alcance:** `forge branch` (backlog).

## P3.2 · Dashboards y dimensionar planes

**Objetivo:** convertir datos en decisiones (D20, D51).
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ pantallas Inicio, Rentabilidad, Dimensionar planes, principios UX), `06-valuation.md` (§ asiento, sugerencias), `07-data-model.md` (§ vistas de lectura).
**Entregables:**
- Vistas `mv_daily_person_project` (refresco 5 min) y `v_plan_utilization`.
- API `/v1/dashboards/{home,projects,plans}` con autorización por ámbito (D10, D63).
- SPA: Inicio completo (incl. "Proyectos" para managers), `/projects` (coste vs catálogo vs horas, €/h IA, top PRs), `/plan-sizing` (uso vs incluido 3 meses, asiento sin consumir, sugerencias explicadas).
- Badges provisional/estimado/calculado; paleta validada en claro/oscuro.
**Aceptación:** tests de autorización (no-manager no ve detalle ajeno); plan infrautilizado < 30 % durante 3 meses genera sugerencia con cifra de ahorro.
**Fuera de alcance:** `/models`, simulación en otra suscripción, alertas (backlog).

## P3.3 · Cierre mensual e informe cliente

**Objetivo:** congelar el mes y generar el informe repercutible (D21, D49, D50).
**Lee:** `AGENTS.md`, `06-valuation.md` (§ cierre de periodo), `03-domain.md` (invariante 7), `09-api-spa.md` (§ periodos, informes, pantallas Cierre e Informe), `07-data-model.md` (§ valuation).
**Entregables:**
- `closePeriod`/`reopenPeriod` (auditados), checklist por persona (días confirmados, alias sin decidir, consumos sin valorar, dispositivos sin conexión), `period_snapshots` versionados, ingesta tardía como línea "Ajustes de meses anteriores" (D55).
- Recordatorios desde el día 25: banner en SPA y aviso en statusline/`forge status`.
- SPA `/period-close` y `/reports`: vista previa imprimible (el navegador genera el PDF) y export Excel (`exceljs`) con desglose cliente → proyecto → tarea → work item/PR → modelo, horas y €/h IA.
**Aceptación:** tras cerrar, nuevas reglas o precios no alteran importes del mes; un consumo tardío no cambia el snapshot y aparece como ajuste en el cierre siguiente; reabrir + recerrar crea versión +1; el Excel cuadra con la suma de snapshots.
**Fuera de alcance:** PDF generado en servidor, envío por email.
