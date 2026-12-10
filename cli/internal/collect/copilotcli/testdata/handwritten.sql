-- Sesiones escritas a mano para los tests de copilotcli (t0 = 2026-12-01T09:00:00Z).
CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, repository TEXT, host_type TEXT, branch TEXT, summary TEXT,
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE turns (id INTEGER PRIMARY KEY, session_id TEXT, user_message TEXT, assistant_response TEXT);
CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, turn_index INTEGER,
  agent_id TEXT, parent_tool_call_id TEXT, model TEXT NOT NULL, copilot_usage_model TEXT,
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
  total_nano_aiu INTEGER, request_multiplier REAL, duration_ms INTEGER, time_to_first_token_ms INTEGER, output_ttft_ms REAL,
  inter_token_latency_ms INTEGER, initiator TEXT, api_endpoint TEXT, reasoning_effort TEXT, finish_reason TEXT,
  content_filter_triggered INTEGER, token_details_json TEXT, created_at TEXT DEFAULT (datetime('now')), event_id TEXT);
INSERT INTO schema_version VALUES (11);
INSERT INTO sessions VALUES ('ses_ana_0001', '/home/ana/dev/vw-picking', 'hiberus-i50/vw-picking', 'github', 'main',
  'SECRETO-SUMMARY', '2026-12-01T09:00:00.000Z', '2026-12-01T09:10:00.000Z');
INSERT INTO sessions VALUES ('ses_ana_0002', '/home/ana/dev/vw-picking', NULL, NULL, NULL, NULL,
  '2026-12-01 09:00:50', '2026-12-01 09:01:00');
INSERT INTO turns VALUES (1, 'ses_ana_0001', 'SECRETO-PROMPT', 'SECRETO-RESPONSE');
-- 1: primera llamada del turno, con caché y razonamiento.
INSERT INTO assistant_usage_events (id, session_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
  reasoning_tokens, total_nano_aiu, duration_ms, initiator, reasoning_effort, token_details_json, created_at)
  VALUES (1, 'ses_ana_0001', 'claude-sonnet-4.5', 6500, 380, 5000, 400, 80, 54614700, 3000, 'user', 'high',
  '[{"SECRETO-DETAILS":1}]', '2026-12-01T09:00:04.000Z');
-- 2: modelo incluido (coste 0): se descarta sin contar (D58).
INSERT INTO assistant_usage_events (id, session_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
  reasoning_tokens, total_nano_aiu, duration_ms, initiator, reasoning_effort, created_at)
  VALUES (2, 'ses_ana_0001', 'gpt-4.1', 900, 40, 0, 0, 0, 0, 800, 'agent', NULL, '2026-12-01T09:00:10.000Z');
-- 3: subagente.
INSERT INTO assistant_usage_events (id, session_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
  reasoning_tokens, total_nano_aiu, duration_ms, initiator, reasoning_effort, created_at)
  VALUES (3, 'ses_ana_0001', 'claude-haiku-4.5', 2000, 100, 1500, 0, 0, 3000000, 1200, 'sub-agent', 'medium', '2026-12-01T09:00:20.000Z');
-- 4: compactación.
INSERT INTO assistant_usage_events (id, session_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
  reasoning_tokens, total_nano_aiu, duration_ms, initiator, reasoning_effort, created_at)
  VALUES (4, 'ses_ana_0001', 'claude-sonnet-4.5', 8000, 900, 0, 0, 0, 120000000, 9000, 'compaction', NULL, '2026-12-01T09:00:30.000Z');
-- 5: versión antigua sin initiator, fecha por defecto de SQLite, esfuerzo desconocido.
INSERT INTO assistant_usage_events (id, session_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
  reasoning_tokens, total_nano_aiu, duration_ms, initiator, reasoning_effort, created_at)
  VALUES (5, 'ses_ana_0002', 'gpt-5.3-codex', 300, 50, 0, 0, 0, 1000000000, NULL, NULL, 'xhigh', '2026-12-01 09:01:00');
-- 6: input menor que la caché: malformada.
INSERT INTO assistant_usage_events (id, session_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
  reasoning_tokens, total_nano_aiu, duration_ms, initiator, reasoning_effort, created_at)
  VALUES (6, 'ses_ana_0001', 'claude-sonnet-4.5', 100, 10, 200, 0, 0, 5000, 100, 'agent', NULL, '2026-12-01T09:01:10.000Z');
-- 7: razonamiento mayor que la salida: malformada.
INSERT INTO assistant_usage_events (id, session_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
  reasoning_tokens, total_nano_aiu, duration_ms, initiator, reasoning_effort, created_at)
  VALUES (7, 'ses_ana_0001', 'claude-sonnet-4.5', 100, 10, 0, 0, 20, 5000, 100, 'agent', NULL, '2026-12-01T09:01:20.000Z');
