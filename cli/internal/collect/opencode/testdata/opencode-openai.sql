-- OpenCode 2.5.1 con ChatGPT, Windows, 2026-12-14. Solo metadatos de la prueba.
-- Identificadores y ruta sustituidos, fechas desplazadas en bloque.
CREATE TABLE IF NOT EXISTS session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, version TEXT NOT NULL, time_created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
INSERT INTO session_v2 VALUES ('root', NULL, '/test/openai', '2.5.1', 1797242400000);
INSERT INTO session_message VALUES ('root-6', 'root', 'user', 6, 1797242401685, 1797242401686, '{"time":{"created":1797242401685}}');
INSERT INTO session_message VALUES ('root-7', 'root', 'assistant', 7, 1797242401713, 1797242403089, '{"model":{"providerID":"openai","id":"gpt-6-luna","variant":"low"},"tokens":{"input":4291,"output":5,"cache":{"read":0,"write":0},"reasoning":0},"cost":0,"time":{"created":1797242401713,"completed":1797242403087}}');
INSERT INTO session_message VALUES ('root-16', 'root', 'user', 16, 1797242426754, 1797242426755, '{"time":{"created":1797242426754}}');
INSERT INTO session_message VALUES ('root-17', 'root', 'assistant', 17, 1797242426853, 1797242432994, '{"model":{"providerID":"openai","id":"gpt-6-luna","variant":"low"},"tokens":{"input":268,"output":46,"cache":{"read":4096,"write":0},"reasoning":114},"cost":0,"time":{"created":1797242426853,"completed":1797242432990}}');
INSERT INTO session_message VALUES ('root-28', 'root', 'assistant', 28, 1797242433059, 1797242438624, '{"model":{"providerID":"openai","id":"gpt-6-luna","variant":"low"},"tokens":{"input":432,"output":7,"cache":{"read":4224,"write":0},"reasoning":64},"cost":0,"time":{"created":1797242433059,"completed":1797242438622}}');
INSERT INTO session_message VALUES ('root-36', 'root', 'synthetic', 36, 1797242438641, 1797242438642, '{"time":{"created":1797242438641}}');
INSERT INTO session_message VALUES ('root-37', 'root', 'assistant', 37, 1797242438660, 1797242441526, '{"model":{"providerID":"openai","id":"gpt-6-luna","variant":"low"},"tokens":{"input":4781,"output":5,"cache":{"read":0,"write":0},"reasoning":0},"cost":0,"time":{"created":1797242438660,"completed":1797242441523}}');
INSERT INTO session_message VALUES ('root-47', 'root', 'compaction', 47, 1797242463219, 1797242467061, '{"model":{"providerID":"openai","id":"gpt-6-luna","variant":"low"},"tokens":{"input":5351,"output":155,"cache":{"read":0,"write":0},"reasoning":0},"cost":0,"time":{"created":1797242463219},"status":"completed"}');
INSERT INTO session_v2 VALUES ('child', 'root', '/test/openai', '2.5.1', 1797242432306);
INSERT INTO session_message VALUES ('child-4', 'child', 'user', 4, 1797242432364, 1797242432365, '{"time":{"created":1797242432364}}');
INSERT INTO session_message VALUES ('child-5', 'child', 'assistant', 5, 1797242432387, 1797242434034, '{"model":{"providerID":"openai","id":"gpt-6-luna","variant":"low"},"tokens":{"input":3598,"output":6,"cache":{"read":0,"write":0},"reasoning":0},"cost":0,"time":{"created":1797242432387,"completed":1797242434033}}');
