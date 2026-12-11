CREATE TABLE "pricing"."catalog_models" (
	"provider" text NOT NULL,
	"model_key" text NOT NULL,
	"match_key" text NOT NULL,
	"model_id" text NOT NULL,
	"canonical_raw" text NOT NULL,
	"canonical_declared" boolean NOT NULL,
	"name" text NOT NULL,
	"open_weights" boolean NOT NULL,
	"context_window" integer,
	"priced" boolean NOT NULL,
	"last_seen_on" date NOT NULL,
	CONSTRAINT "catalog_models_provider_model_key_pk" PRIMARY KEY("provider","model_key")
);
--> statement-breakpoint
CREATE TABLE "pricing"."fx_rates" (
	"date" date PRIMARY KEY NOT NULL,
	"usd_eur" numeric(12, 6) NOT NULL,
	"source" text NOT NULL,
	CONSTRAINT "fx_rates_source_check" CHECK ("pricing"."fx_rates"."source" IN ('published', 'carried'))
);
--> statement-breakpoint
CREATE TABLE "pricing"."model_aliases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"raw" text NOT NULL,
	"tool_kind" text,
	"model_id" text,
	"status" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_aliases_raw_tool_unique" UNIQUE NULLS NOT DISTINCT("raw","tool_kind"),
	CONSTRAINT "model_aliases_status_check" CHECK ("pricing"."model_aliases"."status" IN ('auto', 'confirmed', 'pending', 'unpriced')),
	CONSTRAINT "model_aliases_model_check" CHECK (("pricing"."model_aliases"."status" IN ('auto', 'confirmed')) = ("pricing"."model_aliases"."model_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "pricing"."models" (
	"id" text PRIMARY KEY NOT NULL,
	"vendor" text NOT NULL,
	"display_name" text NOT NULL,
	"api_price_provider" text NOT NULL,
	"fast_mode_multiplier" numeric DEFAULT '2' NOT NULL,
	"context_window" integer
);
--> statement-breakpoint
CREATE TABLE "pricing"."price_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"model_key" text NOT NULL,
	"input" numeric NOT NULL,
	"output" numeric NOT NULL,
	"cache_read" numeric,
	"cache_write" numeric,
	"cache_write_1h" numeric,
	"reasoning" numeric,
	"over_200k" jsonb,
	"tiers" jsonb,
	"valid_from" date NOT NULL,
	"source_hash" text NOT NULL,
	CONSTRAINT "price_versions_unique" UNIQUE("provider","model_key","valid_from")
);
--> statement-breakpoint
CREATE TABLE "pricing"."subscription_unit_prices" (
	"subscription_id" uuid NOT NULL,
	"unit_price_usd" numeric(12, 6) NOT NULL,
	"valid_from" date NOT NULL,
	CONSTRAINT "subscription_unit_prices_subscription_id_valid_from_pk" PRIMARY KEY("subscription_id","valid_from")
);
--> statement-breakpoint
ALTER TABLE "pricing"."model_aliases" ADD CONSTRAINT "model_aliases_model_id_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "pricing"."models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pricing"."subscription_unit_prices" ADD CONSTRAINT "subscription_unit_prices_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "pricing"."subscriptions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalog_models_match_key_idx" ON "pricing"."catalog_models" USING btree ("match_key");--> statement-breakpoint
CREATE INDEX "catalog_models_model_id_idx" ON "pricing"."catalog_models" USING btree ("model_id");--> statement-breakpoint
CREATE INDEX "model_aliases_status_idx" ON "pricing"."model_aliases" USING btree ("status");--> statement-breakpoint
-- Seed del precio por crédito (06 § Seed inicial, D81): Copilot, 0,01 $ por crédito desde 2026-06-01.
INSERT INTO "pricing"."subscription_unit_prices" ("subscription_id", "unit_price_usd", "valid_from") VALUES
	('01938000-0000-7000-8000-000000000001', 0.01, '2026-06-01');
