CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
  total_nano_aiu INTEGER, duration_ms INTEGER, initiator TEXT, reasoning_effort TEXT, created_at TEXT);
INSERT INTO schema_version VALUES (11);
INSERT INTO sessions VALUES ('anon-f32de300ea47ac68', 'anon-430eb04d80de3cb0', 'anon-88664929c23f4187', '2026-12-24T17:34:12.676Z', '2026-12-24T17:34:14.453Z');
INSERT INTO assistant_usage_events VALUES (1, 'anon-f32de300ea47ac68', 'gpt-5.4', 1014, 24, 314, 64, 5, NULL, 6, 'user', 'medium', '2026-12-24T17:34:12.781Z');
INSERT INTO assistant_usage_events VALUES (2, 'anon-f32de300ea47ac68', 'gpt-5.4', 1015, 25, 315, 65, NULL, NULL, 5, 'compaction', NULL, '2026-12-24T17:34:13.362Z');
INSERT INTO assistant_usage_events VALUES (3, 'anon-f32de300ea47ac68', 'gpt-5.4', 1016, 26, 316, 66, 5, NULL, 5, 'user', 'medium', '2026-12-24T17:34:13.855Z');
INSERT INTO assistant_usage_events VALUES (4, 'anon-f32de300ea47ac68', 'gpt-5.4', 1017, 27, 317, 67, NULL, NULL, 5, 'compaction', NULL, '2026-12-24T17:34:14.452Z');
