-- ChatGPT queda sin precio por crédito. Los rollouts de Codex solo aportan
-- tokens y la tarifa API no acredita el gasto de la suscripción.
INSERT INTO "pricing"."subscriptions" ("id", "code", "name", "unit", "fallback_price_provider") VALUES
  ('01938000-0000-7000-8000-000000000004', 'chatgpt', 'ChatGPT', 'credits', NULL);
--> statement-breakpoint
-- Canal exacto para Desktop, CLI y extensión oficial. No incluye terceros.
INSERT INTO "usage"."channel_mappings" ("tool_kind", "provider_raw", "subscription_id") VALUES
  ('codex', 'openai', '01938000-0000-7000-8000-000000000004');
