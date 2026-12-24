CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
  total_nano_aiu INTEGER, duration_ms INTEGER, initiator TEXT, reasoning_effort TEXT, created_at TEXT);
INSERT INTO schema_version VALUES (11);
INSERT INTO sessions VALUES ('anon-63f4c548e30ef666', 'anon-eb88f605740e5599', 'anon-88664929c23f4187', '2026-12-24T17:34:19.274Z', '2026-12-24T17:34:20.686Z');
INSERT INTO assistant_usage_events VALUES (1, 'anon-63f4c548e30ef666', 'gpt-5.4', 1018, 28, 318, 68, 5, NULL, 6, 'user', 'medium', '2026-12-24T17:34:19.368Z');
INSERT INTO assistant_usage_events VALUES (2, 'anon-63f4c548e30ef666', 'gpt-5.4', 97000, 29, 319, 69, 5, NULL, 5, 'user', 'medium', '2026-12-24T17:34:19.915Z');
INSERT INTO assistant_usage_events VALUES (3, 'anon-63f4c548e30ef666', 'gpt-5.4', 1020, 30, 320, 70, NULL, NULL, 2, 'compaction', NULL, '2026-12-24T17:34:20.010Z');
INSERT INTO assistant_usage_events VALUES (4, 'anon-63f4c548e30ef666', 'gpt-5.4', 97000, 31, 321, 71, 5, NULL, 2, 'agent', 'medium', '2026-12-24T17:34:20.015Z');
INSERT INTO assistant_usage_events VALUES (5, 'anon-63f4c548e30ef666', 'gpt-5.4', 1022, 32, 322, 72, NULL, NULL, 48, 'compaction', NULL, '2026-12-24T17:34:20.089Z');
INSERT INTO assistant_usage_events VALUES (6, 'anon-63f4c548e30ef666', 'gpt-5.4', 97000, 33, 323, 73, 5, NULL, 50, 'agent', 'medium', '2026-12-24T17:34:20.142Z');
INSERT INTO assistant_usage_events VALUES (7, 'anon-63f4c548e30ef666', 'gpt-5.4', 1024, 34, 324, 74, 5, NULL, 5, 'user', 'medium', '2026-12-24T17:34:20.697Z');
