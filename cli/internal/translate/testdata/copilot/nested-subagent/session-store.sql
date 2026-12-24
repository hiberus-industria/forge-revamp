CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
  total_nano_aiu INTEGER, duration_ms INTEGER, initiator TEXT, reasoning_effort TEXT, created_at TEXT);
INSERT INTO schema_version VALUES (11);
INSERT INTO sessions VALUES ('anon-9ca16b35ddc27e35', 'anon-bd99a3a1fcb0950a', 'anon-88664929c23f4187', '2026-12-24T17:34:07.586Z', '2026-12-24T17:34:07.672Z');
INSERT INTO assistant_usage_events VALUES (1, 'anon-9ca16b35ddc27e35', 'gpt-5.4', 1008, 18, 308, 58, 5, NULL, 5, 'user', 'medium', '2026-12-24T17:34:07.678Z');
INSERT INTO assistant_usage_events VALUES (2, 'anon-9ca16b35ddc27e35', 'gpt-5.4', 1009, 19, 309, 59, 5, NULL, 45, 'sub-agent', 'medium', '2026-12-24T17:34:07.747Z');
INSERT INTO assistant_usage_events VALUES (3, 'anon-9ca16b35ddc27e35', 'gpt-5.4', 1010, 20, 310, 60, 5, NULL, 45, 'sub-agent', 'medium', '2026-12-24T17:34:07.816Z');
INSERT INTO assistant_usage_events VALUES (4, 'anon-9ca16b35ddc27e35', 'gpt-5.4', 1011, 21, 311, 61, 5, NULL, 2, 'sub-agent', 'medium', '2026-12-24T17:34:07.866Z');
INSERT INTO assistant_usage_events VALUES (5, 'anon-9ca16b35ddc27e35', 'gpt-5.4', 1012, 22, 312, 62, 5, NULL, 49, 'sub-agent', 'medium', '2026-12-24T17:34:07.933Z');
INSERT INTO assistant_usage_events VALUES (6, 'anon-9ca16b35ddc27e35', 'gpt-5.4', 1013, 23, 313, 63, 5, NULL, 44, 'agent', 'medium', '2026-12-24T17:34:07.998Z');
