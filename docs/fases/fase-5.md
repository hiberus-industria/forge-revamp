# F5 · Decisión y cierre

Resultado: los cuatro dashboards de decisión (D20), cierre mensual con snapshot y el informe por cliente.

## P5.1 · Dashboards y sugerencias de planes — M

**Objetivo:** convertir datos en decisiones.
**Lee:** `AGENTS.md`, `09-api-spa.md` (§ pantallas Inicio, Rentabilidad, Eficiencia, Dimensionar planes, principios UX), `06-valoracion.md` (§ asiento, sugerencias), `07-datos.md` (§ vistas de lectura).
**Entregables:**
- Vistas materializadas (`mv_daily_person_project`, `v_plan_utilization`) con refresco cada 5 min.
- API `/v1/dashboards/{home,projects,models,plans}` con autorización por ámbito (D10).
- SPA: Inicio completo (incl. "Proyectos que gestiono"), `/projects` (coste vs catálogo vs horas, €/h IA, top PRs), `/models` (mix, caché, coste por PR), `/plan-sizing` (uso vs incluido 3 meses, asiento sin consumir, sugerencias explicadas con simulación en otra suscripción).
- Gráficos accesibles (paleta validada claro/oscuro), badges provisional/estimado/calculado.
**Aceptación:** tests de autorización (persona no-manager no ve detalle ajeno); test de sugerencia: plan infrautilizado < 30 % durante 3 meses genera sugerencia con cifra de ahorro.
**Fuera de alcance:** alertas (D13), Teams.

## P5.2 · Cierre mensual e informe cliente — M

**Objetivo:** congelar el mes y generar el informe repercutible (D21, D49, D50).
**Lee:** `AGENTS.md`, `06-valoracion.md` (§ cierre de periodo), `03-dominio.md` (invariante 7), `09-api-spa.md` (§ periodos, informes, pantallas Cierre e Informe), `07-datos.md` (§ valuation).
**Entregables:**
- `closePeriod`/`reopenPeriod` (auditados), checklist por persona, `period_snapshots` versionados, ingesta tardía como línea "Ajustes de meses anteriores" (D55).
- Recordatorios: banner en SPA y aviso en statusline/`forge status` desde el día 25.
- SPA `/period-close` e `/reports`; export PDF (render HTML → PDF con Playwright en el worker) y Excel (`exceljs`) con desglose cliente → proyecto → partida → work item/PR → modelo, horas y €/h IA.
**Aceptación:** tests: tras cerrar, nuevas reglas o precios no alteran importes del mes; un consumo tardío no cambia el snapshot y aparece como ajuste en el cierre siguiente; reabrir + recerrar crea versión +1; informe Excel cuadra con la suma de snapshots.
**Fuera de alcance:** envío por email.
