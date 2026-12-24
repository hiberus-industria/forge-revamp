-- P4.4a · Estado de cada herramienta en el heartbeat (D104), Codex (D213) y canales de Copilot (D58).
-- `device_status.collectors` y `device_status.backfill` siguen en la tabla y este código no las nombra: las
-- lee la imagen anterior si hay que volver a ella (D125). Las borra una migración de P4.7; Drizzle Kit no
-- la genera, porque ya no están en `schema.ts`.
ALTER TABLE "identity"."device_status" ADD COLUMN "tools" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "pricing"."subscriptions" ADD COLUMN "paid_by_company" boolean DEFAULT true NOT NULL;--> statement-breakpoint

-- Codex de terminal va con la cuenta de cada persona: coste 0 €, con su tarifa API. El de VS Code gasta
-- créditos de Copilot.
INSERT INTO "pricing"."subscriptions" ("id", "code", "name", "unit", "fallback_price_provider", "paid_by_company") VALUES
	('01938000-0000-7000-8000-000000000004', 'codex', 'Codex', 'usd', NULL, false);--> statement-breakpoint
INSERT INTO "usage"."channel_mappings" ("tool_kind", "provider_raw", "subscription_id") VALUES
	('codex', 'openai', '01938000-0000-7000-8000-000000000004'),
	('codex', 'github-copilot', '01938000-0000-7000-8000-000000000001');--> statement-breakpoint

-- Copilot CLI y los agentes de VS Code también publican lo que se gasta con una clave propia (OpenAI,
-- OpenRouter…), y eso no lo paga Hiberus (D58): solo vale lo que sirve GitHub. Los CLI publicados mandan
-- siempre `github-copilot`, así que ningún uso guardado cambia de suscripción.
UPDATE "usage"."channel_mappings" SET "provider_raw" = 'github-copilot'
WHERE "tool_kind" IN ('copilot_cli', 'copilot_vscode') AND "provider_raw" = '*';
