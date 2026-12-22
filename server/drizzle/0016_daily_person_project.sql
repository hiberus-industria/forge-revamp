-- P3.2a · Proyectos (07 § Vistas de lectura, D200): gasto valorado por día de Madrid, persona,
-- proyecto, tarea, issue y herramienta. `project_id` nulo = sin imputar. Sin el cliente: lo pone
-- quien lee, porque un manager puede cambiarlo sin que haya usos nuevos (D86). Los meses cerrados se
-- leen de sus snapshots; esta vista les da solo el gasto por día. La rehace `reporting.refresh`.
CREATE MATERIALIZED VIEW "reporting"."mv_daily_person_project" AS
SELECT
	("occurred_at" AT TIME ZONE 'Europe/Madrid')::date AS "day",
	"period",
	"person_id",
	"project_id",
	"charge_code_id",
	"work_item_id",
	"tool_kind",
	sum("cost_eur") AS "cost_eur",
	sum("api_cost_eur") AS "api_cost_eur",
	count(*)::int AS "events"
FROM "reporting"."v_event_costs"
GROUP BY 1, 2, 3, 4, 5, 6, 7;
--> statement-breakpoint
CREATE UNIQUE INDEX "mv_daily_person_project_pk" ON "reporting"."mv_daily_person_project"
	("day", "period", "person_id", "project_id", "charge_code_id", "work_item_id", "tool_kind")
	NULLS NOT DISTINCT;
--> statement-breakpoint
CREATE INDEX "mv_daily_person_project_period_idx" ON "reporting"."mv_daily_person_project" ("period", "project_id");
