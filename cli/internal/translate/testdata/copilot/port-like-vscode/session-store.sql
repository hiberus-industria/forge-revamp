CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
  total_nano_aiu INTEGER, duration_ms INTEGER, initiator TEXT, reasoning_effort TEXT, created_at TEXT);
INSERT INTO schema_version VALUES (11);
INSERT INTO sessions VALUES ('anon-5a42529f7a8be275', 'anon-dab6f194dfbc3b6f', 'anon-88664929c23f4187', '2026-12-24T17:35:07.795Z', '2026-12-24T17:35:07.892Z');
INSERT INTO assistant_usage_events VALUES (1, 'anon-5a42529f7a8be275', 'gpt-5.4', 1045, 55, 345, 95, 5, 54000045, 5, 'user', 'medium', '2026-12-24T17:35:07.885Z');
INSERT INTO assistant_usage_events VALUES (2, 'anon-5a42529f7a8be275', 'gpt-5.4', 1046, 56, 346, 96, 5, 54000046, 46, 'sub-agent', 'medium', '2026-12-24T17:35:07.956Z');
INSERT INTO assistant_usage_events VALUES (3, 'anon-5a42529f7a8be275', 'gpt-5.4', 1047, 57, 347, 97, 5, 54000047, 2, 'sub-agent', 'medium', '2026-12-24T17:35:08.005Z');
INSERT INTO assistant_usage_events VALUES (4, 'anon-5a42529f7a8be275', 'gpt-5.4', 1048, 58, 348, 98, 5, 54000048, 48, 'agent', 'medium', '2026-12-24T17:35:08.074Z');
