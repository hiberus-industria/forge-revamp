CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
  total_nano_aiu INTEGER, duration_ms INTEGER, initiator TEXT, reasoning_effort TEXT, created_at TEXT);
INSERT INTO schema_version VALUES (11);
INSERT INTO sessions VALUES ('anon-70396c34a102cabb', 'anon-2900147842aafc51', 'anon-88664929c23f4187', '2026-12-24T17:33:57.866Z', '2026-12-24T17:33:57.955Z');
INSERT INTO assistant_usage_events VALUES (1, 'anon-70396c34a102cabb', 'gpt-5.4', 1001, 11, 301, 51, 5, NULL, 6, 'user', 'medium', '2026-12-24T17:33:57.959Z');
INSERT INTO assistant_usage_events VALUES (2, 'anon-70396c34a102cabb', 'gpt-5.4', 1002, 12, 302, 52, 5, NULL, 2, 'agent', 'medium', '2026-12-24T17:33:58.018Z');
INSERT INTO assistant_usage_events VALUES (3, 'anon-70396c34a102cabb', 'gpt-5.4', 1003, 13, 303, 53, 5, NULL, 47, 'agent', 'medium', '2026-12-24T17:33:58.082Z');
