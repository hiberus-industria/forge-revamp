CREATE TABLE schema_version (version INTEGER NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, branch TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER,
  total_nano_aiu INTEGER, duration_ms INTEGER, initiator TEXT, reasoning_effort TEXT, created_at TEXT);
INSERT INTO schema_version VALUES (11);
INSERT INTO sessions VALUES ('anon-a61b662c4ec47032', 'anon-e399068aa6e05227', 'anon-88664929c23f4187', '2026-12-24T17:34:38.586Z', '2026-12-24T17:34:51.776Z');
INSERT INTO assistant_usage_events VALUES (1, 'anon-a61b662c4ec47032', 'gpt-5.4', 1034, 44, 334, 84, 5, NULL, 12, 'user', 'medium', '2026-12-24T17:34:38.739Z');
INSERT INTO assistant_usage_events VALUES (2, 'anon-a61b662c4ec47032', 'gpt-5.4', 1037, 47, 337, 87, 5, NULL, 7, 'user', 'medium', '2026-12-24T17:34:51.791Z');
