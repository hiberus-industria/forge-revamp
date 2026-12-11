CREATE SCHEMA "periods";
--> statement-breakpoint
CREATE SCHEMA "valuation";
--> statement-breakpoint
CREATE TABLE "periods"."periods" (
	"period" char(7) PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"snapshot_version" integer DEFAULT 0 NOT NULL,
	"reopened_at" timestamp with time zone,
	"reopened_by" uuid,
	"reopen_reason" text,
	CONSTRAINT "periods_status_check" CHECK ("periods"."periods"."status" IN ('open', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "valuation"."pending_valuations" (
	"usage_event_id" uuid PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"model_alias_id" uuid,
	"since" timestamp with time zone NOT NULL,
	"last_tried_at" timestamp with time zone NOT NULL,
	CONSTRAINT "pending_valuations_reason_check" CHECK ("valuation"."pending_valuations"."reason" IN ('no_subscription', 'model_pending', 'no_price', 'no_unit_price', 'no_fx'))
);
--> statement-breakpoint
CREATE TABLE "valuation"."valuations" (
	"usage_event_id" uuid PRIMARY KEY NOT NULL,
	"subscription_id" uuid NOT NULL,
	"model_id" text,
	"units" numeric NOT NULL,
	"unit" text NOT NULL,
	"cost_usd" numeric(18, 6) NOT NULL,
	"api_cost_usd" numeric(18, 6),
	"units_method" text NOT NULL,
	"unit_price_usd" numeric(12, 6),
	"price_version_id" uuid,
	"api_price_version_id" uuid,
	"fx_rate_date" date NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"valued_at" timestamp with time zone NOT NULL,
	CONSTRAINT "valuations_unit_check" CHECK ("valuation"."valuations"."unit" IN ('credits', 'usd')),
	CONSTRAINT "valuations_units_method_check" CHECK ("valuation"."valuations"."units_method" IN ('reported', 'calculated', 'estimated', 'unpriced'))
);
--> statement-breakpoint
CREATE TABLE "valuation"."value_cursor" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"change_xid" "xid8" NOT NULL,
	"usage_event_id" uuid NOT NULL,
	CONSTRAINT "value_cursor_single_row" CHECK ("valuation"."value_cursor"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "usage"."usage_events" ADD COLUMN "change_xid" "xid8" DEFAULT pg_current_xact_id() NOT NULL;--> statement-breakpoint
CREATE INDEX "pending_valuations_alias_idx" ON "valuation"."pending_valuations" USING btree ("model_alias_id");--> statement-breakpoint
CREATE INDEX "usage_events_change_idx" ON "usage"."usage_events" USING btree ("change_xid","id");--> statement-breakpoint
-- Referencias a un consumo (07): `usage_event_id` → `usage.usage_events.id`. Se declaran aquí porque
-- un módulo no importa el esquema de otro.
ALTER TABLE "valuation"."valuations" ADD CONSTRAINT "valuations_usage_event_id_fk" FOREIGN KEY ("usage_event_id") REFERENCES "usage"."usage_events"("id");--> statement-breakpoint
ALTER TABLE "valuation"."pending_valuations" ADD CONSTRAINT "pending_valuations_usage_event_id_fk" FOREIGN KEY ("usage_event_id") REFERENCES "usage"."usage_events"("id");--> statement-breakpoint
ALTER TABLE "valuation"."valuations" ADD CONSTRAINT "valuations_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "pricing"."subscriptions"("id");--> statement-breakpoint
-- Vista de lectura (07 § reporting): cada uso con su valoración en euros, al tipo publicado de
-- `fx_rate_date` (D141), con 6 decimales (se redondea a céntimos solo al presentar, D142).
-- P2.3b la amplía con la imputación y el catálogo.
CREATE SCHEMA IF NOT EXISTS "reporting";--> statement-breakpoint
CREATE VIEW "reporting"."v_event_costs" AS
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
	round(v."api_cost_usd" * fx."usd_eur", 6) AS "api_cost_eur"
FROM "usage"."usage_events" e
JOIN "valuation"."valuations" v ON v."usage_event_id" = e."id"
JOIN "pricing"."fx_rates" fx ON fx."date" = v."fx_rate_date";
