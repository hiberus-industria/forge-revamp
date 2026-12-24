CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
  total_nano_aiu INTEGER, duration_ms INTEGER, initiator TEXT, reasoning_effort TEXT, created_at TEXT);
INSERT INTO schema_version VALUES (11);
INSERT INTO sessions VALUES ('anon-718d63246f48bc2b', 'anon-777778f67c94fa52', 'anon-88664929c23f4187', '2026-12-24T17:35:01.851Z', '2026-12-24T17:35:03.137Z');
INSERT INTO assistant_usage_events VALUES (1, 'anon-718d63246f48bc2b', 'gpt-5.4', 1038, 48, 338, 88, 5, 54000038, 6, 'user', 'medium', '2026-12-24T17:35:01.942Z');
INSERT INTO assistant_usage_events VALUES (2, 'anon-718d63246f48bc2b', 'gpt-5.4', 1039, 49, 339, 89, 5, 54000039, 47, 'sub-agent', 'medium', '2026-12-24T17:35:02.017Z');
INSERT INTO assistant_usage_events VALUES (3, 'anon-718d63246f48bc2b', 'gpt-5.4', 1040, 50, 340, 90, 5, 54000040, 2, 'sub-agent', 'medium', '2026-12-24T17:35:02.061Z');
INSERT INTO assistant_usage_events VALUES (4, 'anon-718d63246f48bc2b', 'gpt-5.4', 1041, 51, 341, 91, 5, 54000041, 44, 'agent', 'medium', '2026-12-24T17:35:02.126Z');
INSERT INTO assistant_usage_events VALUES (5, 'anon-718d63246f48bc2b', 'gpt-5.4', 1042, 52, 342, 92, NULL, 54000042, 4, 'compaction', NULL, '2026-12-24T17:35:02.656Z');
INSERT INTO assistant_usage_events VALUES (6, 'anon-718d63246f48bc2b', 'gpt-5.4', 1043, 53, 343, 93, 5, 54000043, 5, 'user', 'medium', '2026-12-24T17:35:03.148Z');
INSERT INTO assistant_usage_events VALUES (7, 'anon-718d63246f48bc2b', 'gpt-5.4', 1044, 54, 344, 94, 5, 54000044, 2, 'agent', 'medium', '2026-12-24T17:35:03.202Z');
