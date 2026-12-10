CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
  total_nano_aiu INTEGER, duration_ms INTEGER, initiator TEXT, reasoning_effort TEXT, created_at TEXT);
INSERT INTO schema_version VALUES (11);
INSERT INTO sessions VALUES ('anon-e76b8f46324dc939', 'anon-714adf46084e70ec', 'anon-e1f8c650f284d820', '2026-12-10T11:53:29.964Z', '2026-12-10T11:53:46.066Z');
INSERT INTO assistant_usage_events VALUES (259, 'anon-e76b8f46324dc939', 'claude-haiku-4.5', 23034, 115, 0, 23024, 42, 2936500000, 1581, 'user', NULL, '2026-12-10T11:53:34.520Z');
INSERT INTO assistant_usage_events VALUES (260, 'anon-e76b8f46324dc939', 'claude-haiku-4.5', 23178, 4, 23024, 149, 0, 251365000, 604, 'agent', NULL, '2026-12-10T11:53:35.180Z');
INSERT INTO assistant_usage_events VALUES (261, 'anon-e76b8f46324dc939', 'claude-haiku-4.5', 23190, 126, 22156, 1024, 53, 413560000, 1679, 'user', NULL, '2026-12-10T11:53:40.840Z');
INSERT INTO assistant_usage_events VALUES (262, 'anon-e76b8f46324dc939', 'claude-haiku-4.5', 23345, 4, 23180, 160, 0, 254300000, 598, 'agent', NULL, '2026-12-10T11:53:41.487Z');
INSERT INTO assistant_usage_events VALUES (263, 'anon-e76b8f46324dc939', 'claude-haiku-4.5', 23346, 148, 22156, 1180, 75, 444060000, 1717, 'user', NULL, '2026-12-10T11:53:47.814Z');
INSERT INTO assistant_usage_events VALUES (264, 'anon-e76b8f46324dc939', 'claude-haiku-4.5', 23523, 4, 23336, 182, 0, 258610000, 621, 'agent', NULL, '2026-12-10T11:53:48.490Z');
