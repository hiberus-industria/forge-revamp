CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
  total_nano_aiu INTEGER, duration_ms INTEGER, initiator TEXT, reasoning_effort TEXT, created_at TEXT);
INSERT INTO schema_version VALUES (11);
INSERT INTO sessions VALUES ('anon-096fe68c5f89469f', 'anon-638c451b9c3458b8', 'anon-88664929c23f4187', '2026-12-24T17:34:02.686Z', '2026-12-24T17:34:02.774Z');
INSERT INTO assistant_usage_events VALUES (1, 'anon-096fe68c5f89469f', 'gpt-5.4', 1004, 14, 304, 54, 5, NULL, 6, 'user', 'medium', '2026-12-24T17:34:02.781Z');
INSERT INTO assistant_usage_events VALUES (2, 'anon-096fe68c5f89469f', 'gpt-5.4', 1005, 15, 305, 55, 5, NULL, 45, 'sub-agent', 'medium', '2026-12-24T17:34:02.852Z');
INSERT INTO assistant_usage_events VALUES (3, 'anon-096fe68c5f89469f', 'gpt-5.4', 1006, 16, 306, 56, 5, NULL, 2, 'sub-agent', 'medium', '2026-12-24T17:34:02.916Z');
INSERT INTO assistant_usage_events VALUES (4, 'anon-096fe68c5f89469f', 'gpt-5.4', 1007, 17, 307, 57, 5, NULL, 45, 'agent', 'medium', '2026-12-24T17:34:02.982Z');
