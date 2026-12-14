-- OpenCode con ChatGPT comparte la suscripción de Codex (0010).
-- El proveedor procede de session_message.data.model.providerID.
INSERT INTO "usage"."channel_mappings" ("tool_kind", "provider_raw", "subscription_id") VALUES
  ('opencode', 'openai', '01938000-0000-7000-8000-000000000004');
