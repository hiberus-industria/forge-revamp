-- Algunas bases de desarrollo ya aplicaron la tarifa API de ChatGPT como 0012 o 0013.
ALTER TABLE "pricing"."subscriptions" ADD COLUMN IF NOT EXISTS "use_api_price" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'pricing.subscriptions'::regclass AND conname = 'subscriptions_api_price_check'
  ) THEN
    ALTER TABLE "pricing"."subscriptions" ADD CONSTRAINT "subscriptions_api_price_check" CHECK (NOT "pricing"."subscriptions"."use_api_price" OR ("pricing"."subscriptions"."unit" = 'usd' AND "pricing"."subscriptions"."fallback_price_provider" IS NULL));
  END IF;
END;
$$;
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
--> statement-breakpoint
-- El proveedor del turno distingue Copilot de ChatGPT. Los créditos se calculan al valorar.
INSERT INTO "usage"."channel_mappings" ("tool_kind", "provider_raw", "subscription_id")
SELECT 'codex', 'vscode-proxy', id FROM "pricing"."subscriptions" WHERE code = 'copilot'
ON CONFLICT ("tool_kind", "provider_raw") DO UPDATE SET "subscription_id" = EXCLUDED."subscription_id";
