CREATE SCHEMA "pricing";
--> statement-breakpoint
CREATE SCHEMA "usage";
--> statement-breakpoint
CREATE TABLE "pricing"."subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"unit" text NOT NULL,
	"fallback_price_provider" text,
	CONSTRAINT "subscriptions_code_unique" UNIQUE("code"),
	CONSTRAINT "subscriptions_unit_check" CHECK ("pricing"."subscriptions"."unit" IN ('credits', 'usd'))
);
--> statement-breakpoint
CREATE TABLE "usage"."channel_mappings" (
	"tool_kind" text NOT NULL,
	"provider_raw" text NOT NULL,
	"subscription_id" uuid NOT NULL,
	CONSTRAINT "channel_mappings_tool_kind_provider_raw_pk" PRIMARY KEY("tool_kind","provider_raw")
);
--> statement-breakpoint
CREATE TABLE "usage"."sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"device_id" uuid NOT NULL,
	"tool_kind" text NOT NULL,
	"external_id" text NOT NULL,
	"parent_external_id" text,
	"started_at" timestamp with time zone NOT NULL,
	"last_event_at" timestamp with time zone NOT NULL,
	CONSTRAINT "sessions_device_tool_external_key" UNIQUE("device_id","tool_kind","external_id")
);
--> statement-breakpoint
CREATE TABLE "usage"."usage_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"person_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"tool_kind" text NOT NULL,
	"tool_version" text,
	"provider_raw" text NOT NULL,
	"model_raw" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"period" char(7) NOT NULL,
	"tok_input" bigint NOT NULL,
	"tok_output" bigint NOT NULL,
	"tok_cache_read" bigint NOT NULL,
	"tok_cache_write_5m" bigint NOT NULL,
	"tok_cache_write_1h" bigint NOT NULL,
	"tok_reasoning" bigint NOT NULL,
	"reported_cost_usd" numeric,
	"reported_credits" numeric,
	"ctx_repo" text,
	"ctx_branch" text,
	"ctx_path" text,
	"ctx_path_kind" text,
	"speed" text DEFAULT 'standard' NOT NULL,
	"parser_rev" integer NOT NULL,
	"duration_ms" bigint,
	"estimated" boolean NOT NULL,
	"ingested_at" timestamp with time zone NOT NULL,
	"initiator" text,
	"effort" text,
	"context_limit" integer,
	"measures_replaced_at" timestamp with time zone,
	CONSTRAINT "usage_events_event_id_unique" UNIQUE("event_id"),
	CONSTRAINT "usage_events_speed_check" CHECK ("usage"."usage_events"."speed" IN ('standard', 'fast')),
	CONSTRAINT "usage_events_path_kind_check" CHECK ("usage"."usage_events"."ctx_path_kind" IS NULL OR "usage"."usage_events"."ctx_path_kind" IN ('posix', 'windows', 'wsl')),
	CONSTRAINT "usage_events_initiator_check" CHECK ("usage"."usage_events"."initiator" IS NULL OR "usage"."usage_events"."initiator" IN ('user', 'agent', 'subagent', 'compaction')),
	CONSTRAINT "usage_events_effort_check" CHECK ("usage"."usage_events"."effort" IS NULL OR "usage"."usage_events"."effort" IN ('low', 'medium', 'high', 'max'))
);
--> statement-breakpoint
ALTER TABLE "identity"."devices" DROP CONSTRAINT "devices_person_machine_key";--> statement-breakpoint
ALTER TABLE "usage"."usage_events" ADD CONSTRAINT "usage_events_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "usage"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "usage_events_person_occurred_idx" ON "usage"."usage_events" USING btree ("person_id","occurred_at");--> statement-breakpoint
CREATE INDEX "usage_events_period_idx" ON "usage"."usage_events" USING btree ("period");--> statement-breakpoint
CREATE INDEX "usage_events_repo_branch_idx" ON "usage"."usage_events" USING btree ("ctx_repo","ctx_branch");--> statement-breakpoint
CREATE INDEX "usage_events_session_idx" ON "usage"."usage_events" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "devices_person_machine_active_key" ON "identity"."devices" USING btree ("person_id","machine_hash") WHERE "identity"."devices"."revoked_at" IS NULL;--> statement-breakpoint
-- channel_mappings → pricing.subscriptions: la FK va aquí porque usage no importa el esquema de pricing.
ALTER TABLE "usage"."channel_mappings" ADD CONSTRAINT "channel_mappings_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "pricing"."subscriptions"("id");--> statement-breakpoint
-- Seed de suscripciones (06 § Seed inicial, D81). Kiro llega en una fase posterior.
INSERT INTO "pricing"."subscriptions" ("id", "code", "name", "unit", "fallback_price_provider") VALUES
	('01938000-0000-7000-8000-000000000001', 'copilot', 'Copilot', 'credits', 'github-copilot'),
	('01938000-0000-7000-8000-000000000002', 'claude_enterprise', 'Claude Enterprise', 'usd', NULL),
	('01938000-0000-7000-8000-000000000003', 'litellm', 'LiteLLM → TensorX', 'usd', 'tensorx');--> statement-breakpoint
-- Canales que paga Hiberus (D58, D60); la entrada exacta gana al comodín. Cambian por migración (D96).
INSERT INTO "usage"."channel_mappings" ("tool_kind", "provider_raw", "subscription_id") VALUES
	('claude_code', '*', '01938000-0000-7000-8000-000000000002'),
	('claude_code', 'github-copilot', '01938000-0000-7000-8000-000000000001'),
	('copilot_cli', '*', '01938000-0000-7000-8000-000000000001'),
	('copilot_vscode', '*', '01938000-0000-7000-8000-000000000001'),
	('opencode', 'litellm', '01938000-0000-7000-8000-000000000003'),
	('opencode', 'github-copilot', '01938000-0000-7000-8000-000000000001');
