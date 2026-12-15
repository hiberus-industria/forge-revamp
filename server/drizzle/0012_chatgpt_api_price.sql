ALTER TABLE "pricing"."subscriptions" ADD COLUMN "use_api_price" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pricing"."subscriptions" ADD CONSTRAINT "subscriptions_api_price_check" CHECK (NOT "pricing"."subscriptions"."use_api_price" OR ("pricing"."subscriptions"."unit" = 'usd' AND "pricing"."subscriptions"."fallback_price_provider" IS NULL));
--> statement-breakpoint
-- También admite las bases de desarrollo que ya vinculaban ChatGPT a créditos.
-- Los eventos y sus medidas quedan intactos. El barrido reintenta los pendientes.
INSERT INTO "pricing"."subscriptions" ("id", "code", "name", "unit", "use_api_price") VALUES
  ('01938000-0000-7000-8000-000000000004', 'chatgpt', 'ChatGPT', 'usd', true)
ON CONFLICT ("code") DO UPDATE SET
  "unit" = 'usd', "fallback_price_provider" = NULL, "use_api_price" = true;
--> statement-breakpoint
INSERT INTO "usage"."channel_mappings" ("tool_kind", "provider_raw", "subscription_id")
SELECT tool, 'openai', s.id
FROM "pricing"."subscriptions" s CROSS JOIN (VALUES ('codex'), ('opencode')) AS tools(tool)
WHERE s.code = 'chatgpt'
ON CONFLICT ("tool_kind", "provider_raw") DO UPDATE SET "subscription_id" = EXCLUDED."subscription_id";
