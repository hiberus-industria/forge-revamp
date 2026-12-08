# F3 · Integraciones, decisión y cierre

Resultado: PRs de GitHub enlazadas con sus issues y su tarea Redmine, con coste en cada PR (issues, ramas y campo «Redmine» llegan antes, en P2.3c); dashboards de decisión; cierre mensual con snapshot e informe por cliente. **P3.1 va primero** (sus PRs alimentan Rentabilidad y el informe cliente); después P3.2 y P3.3 son independientes y pueden hacerse en paralelo.

## P3.1 · Coste por PR

**Objetivo:** publicar el coste de cada PR y enlazarla con sus issues y su tarea (D38, D46, D47, D75, D83).
**Lee:** `AGENTS.md`, `04-acl.md` (§ GitHub), `05-attribution.md` (§ coste por PR), `07-data-model.md` (§ catalog, § vistas de lectura), ADR-10.
**Entregables:**
- Webhook `pull_request` en `integrations/github` (creado en P2.3c) y sync de `ChangeRequest` (con rama base) + issues de cierre; sin importar PRs anteriores a la instalación (D75).
- Detección de ramas de integración (`05` § ramas de integración) y recálculo del coste de las PRs afectadas cuando una rama entra o sale.
- Vista `mv_change_request_costs` (ventana de la rama, sin ramas de integración, D75), `GET /v1/change-requests/{repo}/{n}/cost`, job `reporting.prComment` (debounce 15 min, final al merge, upsert por marcador `<!-- forge:pr-cost -->`).
**Aceptación:** tests: dos actualizaciones de PR generan un solo comentario editado; desglose por herramienta correcto; el comentario no contiene nombres (D59); un uso en `develop` no entra en ninguna PR; tras una PR `develop → pre`, un uso en `pre` no entra en la PR `pre → main`; con la PR `56-login-parte2 → 56-login`, la PR de `56-login` (issue #56) sigue sumando su rama; una rama sin issue que pasa a ser destino recalcula la PR que sale de ella; un uso en la rama antes de crearse la rama (o la PR) no cuenta.
**Fuera de alcance:** `forge branch` (backlog).

## P3.2 · Dashboards

**Objetivo:** convertir datos en decisiones (D20).
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ pantallas Inicio y Rentabilidad, principios UX), `06-valuation.md` (§ las tres cifras), `07-data-model.md` (§ vistas de lectura).
**Entregables:**
- Vista `mv_daily_person_project` (refresco 5 min).
- API `/v1/dashboards/{home,projects}` con autorización por ámbito (D10, D63).
- SPA: Inicio completo (incl. "Proyectos" para managers), `/projects` (coste vs catálogo vs horas, €/h IA, top PRs).
- Badges provisional/estimado/calculado; paleta validada en claro/oscuro.
**Aceptación:** tests de autorización (no-manager no ve detalle ajeno); la suma de Rentabilidad de un mes cuadra con Σ coste de los usos imputados (más "Sin imputar").
**Fuera de alcance:** `/models`, alertas (backlog).

## P3.3 · Cierre mensual e informe cliente

**Objetivo:** congelar el mes y generar el informe repercutible (D21, D49, D50).
**Lee:** `AGENTS.md`, `06-valuation.md` (§ cierre de periodo), `03-domain.md` (invariante 7), `09-api-spa.md` (§ periodos, informes, pantallas Cierre e Informe), `07-data-model.md` (§ valuation).
**Entregables:**
- `closePeriod`/`reopenPeriod` (auditados; reabrir solo el último mes cerrado), checklist por persona (días confirmados, alias sin decidir, consumos sin valorar, dispositivos sin conexión), `period_snapshots` versionados, ingesta tardía como línea "Ajustes de meses anteriores" (D55), descontando los ajustes ya publicados.
- Recordatorios desde el día 25: banner en SPA y aviso en statusline/`forge status`.
- SPA `/period-close` y `/reports`: vista previa imprimible (el navegador genera el PDF) y export Excel (`exceljs`) con desglose cliente → proyecto → tarea → work item/PR → modelo, horas y €/h IA.
**Aceptación:** tras cerrar, nuevas asignaciones, vínculos o precios no alteran importes del mes; un consumo tardío no cambia el snapshot y aparece como ajuste en el cierre siguiente; reabrir + recerrar crea versión +1; reabrir un mes anterior al último cerrado → error; un segundo lote tardío del mismo mes solo publica la diferencia nueva; el Excel cuadra con la suma de snapshots.
**Fuera de alcance:** PDF generado en servidor, envío por email.
