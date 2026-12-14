CREATE SCHEMA "attribution";
--> statement-breakpoint
CREATE TABLE "attribution"."active_contexts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"person_id" uuid NOT NULL,
	"device_id" uuid,
	"charge_code_id" uuid,
	"work_item_id" uuid,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	CONSTRAINT "active_contexts_target_check" CHECK (("attribution"."active_contexts"."charge_code_id" IS NULL) <> ("attribution"."active_contexts"."work_item_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "attribution"."attributions" (
	"usage_event_id" uuid PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"source" text,
	"charge_code_id" uuid,
	"work_item_id" uuid,
	"work_item_source" text,
	"frozen_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"resolved_at" timestamp with time zone NOT NULL,
	CONSTRAINT "attributions_status_check" CHECK ("attribution"."attributions"."status" IN ('resolved', 'unresolved')),
	CONSTRAINT "attributions_source_check" CHECK ("attribution"."attributions"."source" IN ('manual', 'active_context', 'work_item')),
	CONSTRAINT "attributions_work_item_source_check" CHECK ("attribution"."attributions"."work_item_source" IN ('manual', 'active_context', 'branch')),
	CONSTRAINT "attributions_resolved_check" CHECK (("attribution"."attributions"."status" = 'resolved') = ("attribution"."attributions"."charge_code_id" IS NOT NULL AND "attribution"."attributions"."source" IS NOT NULL)),
	CONSTRAINT "attributions_work_item_check" CHECK (("attribution"."attributions"."work_item_id" IS NULL) = ("attribution"."attributions"."work_item_source" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "attribution"."confirmed_days" (
	"person_id" uuid NOT NULL,
	"day" date NOT NULL,
	"confirmed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "confirmed_days_person_id_day_pk" PRIMARY KEY("person_id","day")
);
--> statement-breakpoint
CREATE TABLE "attribution"."manual_assignments" (
	"usage_event_id" uuid PRIMARY KEY NOT NULL,
	"charge_code_id" uuid,
	"work_item_id" uuid,
	"by_person_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "manual_assignments_target_check" CHECK ("attribution"."manual_assignments"."charge_code_id" IS NOT NULL OR "attribution"."manual_assignments"."work_item_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "attribution"."resolve_cursor" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"change_xid" "xid8" NOT NULL,
	"usage_event_id" uuid NOT NULL,
	CONSTRAINT "resolve_cursor_single_row" CHECK ("attribution"."resolve_cursor"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "catalog"."work_item_branches" (
	"work_item_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"branch" text NOT NULL,
	CONSTRAINT "work_item_branches_work_item_id_repository_id_branch_pk" PRIMARY KEY("work_item_id","repository_id","branch")
);
--> statement-breakpoint
ALTER TABLE "catalog"."work_item_branches" ADD CONSTRAINT "work_item_branches_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "catalog"."work_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog"."work_item_branches" ADD CONSTRAINT "work_item_branches_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "catalog"."repositories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "active_contexts_person_idx" ON "attribution"."active_contexts" USING btree ("person_id","starts_at");--> statement-breakpoint
CREATE INDEX "attributions_charge_code_idx" ON "attribution"."attributions" USING btree ("charge_code_id");--> statement-breakpoint
CREATE INDEX "attributions_work_item_idx" ON "attribution"."attributions" USING btree ("work_item_id");--> statement-breakpoint
CREATE INDEX "attributions_unresolved_idx" ON "attribution"."attributions" USING btree ("usage_event_id") WHERE "attribution"."attributions"."status" = 'unresolved' AND "attribution"."attributions"."frozen_at" IS NULL;--> statement-breakpoint
CREATE INDEX "work_item_branches_branch_idx" ON "catalog"."work_item_branches" USING btree ("repository_id","branch");--> statement-breakpoint
-- Referencias a otros módulos (07): se declaran aquí porque un módulo no importa el esquema de otro.
ALTER TABLE "attribution"."attributions" ADD CONSTRAINT "attributions_usage_event_id_fk" FOREIGN KEY ("usage_event_id") REFERENCES "usage"."usage_events"("id");--> statement-breakpoint
ALTER TABLE "attribution"."attributions" ADD CONSTRAINT "attributions_charge_code_id_fk" FOREIGN KEY ("charge_code_id") REFERENCES "catalog"."charge_codes"("id");--> statement-breakpoint
ALTER TABLE "attribution"."attributions" ADD CONSTRAINT "attributions_work_item_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "catalog"."work_items"("id");--> statement-breakpoint
ALTER TABLE "attribution"."manual_assignments" ADD CONSTRAINT "manual_assignments_usage_event_id_fk" FOREIGN KEY ("usage_event_id") REFERENCES "usage"."usage_events"("id");--> statement-breakpoint
ALTER TABLE "attribution"."manual_assignments" ADD CONSTRAINT "manual_assignments_charge_code_id_fk" FOREIGN KEY ("charge_code_id") REFERENCES "catalog"."charge_codes"("id");--> statement-breakpoint
ALTER TABLE "attribution"."manual_assignments" ADD CONSTRAINT "manual_assignments_work_item_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "catalog"."work_items"("id");--> statement-breakpoint
ALTER TABLE "attribution"."active_contexts" ADD CONSTRAINT "active_contexts_charge_code_id_fk" FOREIGN KEY ("charge_code_id") REFERENCES "catalog"."charge_codes"("id");--> statement-breakpoint
ALTER TABLE "attribution"."active_contexts" ADD CONSTRAINT "active_contexts_work_item_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "catalog"."work_items"("id");--> statement-breakpoint
-- v_event_costs (07 § Vistas de lectura) con la imputación: partida, proyecto, cliente e issue. Los
-- usos aún sin imputar tienen `attribution_status` nulo; los sin tarea, 'unresolved'. Las columnas
-- nuevas van al final para que CREATE OR REPLACE conserve las de P2.2a.
CREATE OR REPLACE VIEW "reporting"."v_event_costs" AS
SELECT
	e."id" AS "usage_event_id",
	e."person_id",
	e."period",
	e."occurred_at",
	e."tool_kind",
	v."subscription_id",
	v."model_id",
	v."units",
	v."unit",
	v."units_method",
	v."cost_usd",
	v."api_cost_usd",
	v."fx_rate_date",
	fx."usd_eur",
	round(v."cost_usd" * fx."usd_eur", 6) AS "cost_eur",
	round(v."api_cost_usd" * fx."usd_eur", 6) AS "api_cost_eur",
	a."status" AS "attribution_status",
	a."source" AS "attribution_source",
	a."charge_code_id",
	cc."project_id",
	p."client_id",
	a."work_item_id",
	a."work_item_source",
	a."frozen_at"
FROM "usage"."usage_events" e
JOIN "valuation"."valuations" v ON v."usage_event_id" = e."id"
JOIN "pricing"."fx_rates" fx ON fx."date" = v."fx_rate_date"
LEFT JOIN "attribution"."attributions" a ON a."usage_event_id" = e."id"
LEFT JOIN "catalog"."charge_codes" cc ON cc."id" = a."charge_code_id"
LEFT JOIN "catalog"."projects" p ON p."id" = cc."project_id";
