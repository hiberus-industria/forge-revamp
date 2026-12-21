CREATE TABLE "valuation"."period_snapshot_hours" (
	"period" char(7) NOT NULL,
	"snapshot_version" integer NOT NULL,
	"client_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"charge_code_id" uuid,
	"hours" numeric(10, 2) NOT NULL,
	CONSTRAINT "period_snapshot_hours_row_unique" UNIQUE NULLS NOT DISTINCT("period","snapshot_version","project_id","charge_code_id")
);
--> statement-breakpoint
CREATE TABLE "valuation"."period_snapshots" (
	"period" char(7) NOT NULL,
	"snapshot_version" integer NOT NULL,
	"adjusts_period" char(7),
	"person_id" uuid NOT NULL,
	"client_id" uuid,
	"project_id" uuid,
	"charge_code_id" uuid,
	"work_item_id" uuid,
	"subscription_id" uuid NOT NULL,
	"model_id" text,
	"tool_kind" text NOT NULL,
	"units" numeric NOT NULL,
	"cost_usd" numeric(18, 6) NOT NULL,
	"cost_eur" numeric(18, 6) NOT NULL,
	"api_cost_eur" numeric(18, 6),
	"events" integer NOT NULL,
	"unpriced_events" integer NOT NULL,
	CONSTRAINT "period_snapshots_row_unique" UNIQUE NULLS NOT DISTINCT("period","snapshot_version","adjusts_period","person_id","client_id","project_id","charge_code_id","work_item_id","subscription_id","model_id","tool_kind")
);
--> statement-breakpoint
CREATE INDEX "period_snapshots_adjusts_idx" ON "valuation"."period_snapshots" USING btree ("adjusts_period");