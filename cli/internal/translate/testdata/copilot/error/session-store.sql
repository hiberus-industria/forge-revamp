CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
  total_nano_aiu INTEGER, duration_ms INTEGER, initiator TEXT, reasoning_effort TEXT, created_at TEXT);
INSERT INTO schema_version VALUES (11);
INSERT INTO sessions VALUES ('anon-5483ac599055a4dc', 'anon-a3a4b23e6aade36c', 'anon-88664929c23f4187', '2026-12-24T17:34:25.358Z', '2026-12-24T17:34:28.275Z');
INSERT INTO assistant_usage_events VALUES (1, 'anon-5483ac599055a4dc', 'gpt-5.4', 1027, 37, 327, 77, 5, NULL, 2, 'user', 'medium', '2026-12-24T17:34:27.745Z');
