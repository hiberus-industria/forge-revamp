"""Pruebas sin llamadas a modelos. CODEX_HOME siempre apunta a muestras anonimizadas."""
from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import codex_probe
import copilot_probe
import probe

FIXTURES = Path(__file__).parent / "testdata" / "codex"


class CodexProbeTest(unittest.TestCase):
    def test_replay_never_promotes_a_fork_copy_to_original(self):
        files = sorted(codex_probe.rollouts(FIXTURES.parent / "codex-lifecycle"))
        originals, counts = codex_probe.replay(files)
        self.assertEqual(len(originals), 19)
        self.assertEqual(sum(call.tokens for call in originals.values()), 323252)
        self.assertEqual(counts["copias"], 3)
        self.assertEqual(counts["fechas_distintas"], 3)
        self.assertEqual(counts["conflictos"], 0)
        self.assertEqual(originals["t33"].timestamp, "2026-12-14T10:12:00Z")
        self.assertEqual(codex_probe.replay(reversed(files))[0], originals)
        self.assertEqual(codex_probe.replay(files + files)[0], originals)

        # Dos copias de una respuesta sin original no demuestran cuándo ocurrió.
        remaining = [p for p in files if p.name != "rollout-legacy.jsonl"]
        after, counts = codex_probe.replay(remaining)
        self.assertEqual(counts["sin_original"], 1)
        self.assertEqual(after, {k: v for k, v in originals.items() if k != "t33"})

    def test_first_header_owns_nested_fork(self):
        path = FIXTURES.parent / "codex-lifecycle/sessions/rollout-legacy-nested.jsonl"
        header, _, calls = codex_probe.inspect_rollout(path)
        self.assertEqual(header["id"], "olddeep")
        self.assertEqual(header["forked_from_id"], "oldcopy")
        self.assertEqual([c["thread_id"] for c in calls], ["legacy", "oldcopy", "olddeep"])

    def test_context_is_per_turn_even_after_edits_moves_and_interruptions(self):
        root = FIXTURES.parent / "codex-lifecycle"
        originals, counts = codex_probe.replay(codex_probe.rollouts(root))
        self.assertEqual(counts["hilos_multifichero"], 1)
        self.assertEqual(counts["interrupciones"], 1)
        self.assertEqual(counts["varias_raices"], 1)

        def locations(thread):
            rows = sorted(originals.values(), key=lambda call: call.timestamp)
            return [call.cwd for call in rows if call.thread == thread]

        self.assertEqual(locations("root"), ["/test/a", "/test/a", "/test/plain", "/test/b", "/test/b", "/test/b"])
        self.assertEqual(locations("fork"), ["/test/b", "/test/b", "/test/b", "/test/moved"])
        worktree = "/test/worktrees/one/a"
        self.assertEqual(locations("deep"), [worktree, worktree, "/test/a", worktree, worktree])
        self.assertEqual(locations("multi"), ["/test/a"])
        with patch.dict(os.environ, {"CODEX_HOME": str(root)}), redirect_stdout(io.StringIO()) as output:
            self.assertEqual(probe.main(["codex", "lifecycle"]), 0)
        self.assertNotIn("/test/", output.getvalue())
        self.assertNotIn("olddeep", output.getvalue())

    def test_usage_models_compaction_and_child(self):
        root = FIXTURES.parent / "codex-semantics"
        with patch.dict(os.environ, {"CODEX_HOME": str(root)}), redirect_stdout(io.StringIO()) as output:
            self.assertEqual(probe.main(["codex", "semantics"]), 0)
        report = output.getvalue()
        for result in ("registros=7", "subagente=1", "cambios_modelo=1", "compactaciones=1",
                       "contexto_posterior=1", "con_razonamiento=2"):
            self.assertIn(result, report)
        self.assertNotIn("anon-", report)

    def test_invalid_breakdown_is_not_normalized(self):
        path = FIXTURES.parent / "codex-semantics/sessions/rollout-switch.jsonl"
        _, _, calls = codex_probe.inspect_rollout(path)
        original = calls[0]
        self.assertTrue(codex_probe.valid_usage(original))
        for key, value in (("cached_input_tokens", 180331), ("reasoning_output_tokens", 389),
                           ("input_tokens", -1), ("total_tokens", 1), ("cache_write_input_tokens", 5)):
            with self.subTest(key=key):
                self.assertFalse(codex_probe.valid_usage({**original, "usage." + key: value}))

    def test_writer_can_finish_a_split_line_during_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rollout-active.jsonl"
            first = b'{"type":"session_meta","payload":{"id":"a"}}' + b"\r\n"
            second = b'{"type":"turn_context","payload":{"turn_id":"b","model":"\xc3'
            path.write_bytes(first + second)
            reader = codex_probe.metadata(path)
            self.assertEqual(next(reader)[0], "session_meta")
            # El descriptor del lector sigue abierto mientras el escritor completa el UTF-8.
            with path.open("ab", buffering=0) as writer:
                writer.write(b'\xb1"}}\n')
                self.assertEqual(list(reader), [])
                self.assertEqual(list(codex_probe.metadata(path))[1][1]["model"], "ñ")

    def test_rotation_does_not_mix_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rollout-active.jsonl"
            path.write_bytes(b"first\nold\n")
            reader = codex_probe.complete_lines(path)
            self.assertEqual(next(reader), b"first\n")
            path.rename(Path(tmp) / "archived.jsonl")
            path.write_bytes(b"new\n")
            self.assertEqual(list(reader), [b"old\n"])
            self.assertEqual(list(codex_probe.complete_lines(path)), [b"new\n"])

    def test_incomplete_compressed_file_can_be_retried(self):
        # Trama zstd de «first\nsecond\n» con el último byte aún pendiente.
        frame = bytes.fromhex("28b52ffd200d69000066697273740a7365636f6e640a")
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rollout-test.jsonl.zst"
            path.write_bytes(frame[:-1])
            with self.assertRaises((RuntimeError, EOFError)):
                list(codex_probe.complete_lines(path))
            with path.open("ab") as writer:
                writer.write(frame[-1:])
            self.assertEqual(list(codex_probe.complete_lines(path)), [b"first\n", b"second\n"])

    def test_truncation_invalidates_the_pass(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rollout-active.jsonl"
            path.write_bytes(b"first\nsecond\n")
            reader = codex_probe.complete_lines(path)
            self.assertEqual(next(reader), b"first\n")
            path.write_bytes(b"new\n")
            with self.assertRaises(EOFError):
                list(reader)
            self.assertEqual(list(codex_probe.complete_lines(path)), [b"new\n"])

    def test_clients_and_inherited_response(self):
        with patch.dict(os.environ, {"CODEX_HOME": str(FIXTURES)}), redirect_stdout(io.StringIO()) as output:
            self.assertEqual(probe.main(["codex", "local"]), 0)
            self.assertTrue(codex_probe.verify_turns("thread-1", probe.check))
        report = output.getvalue()
        for client in ("Desktop", "VS Code", "VS Code Agent Host", "exec"):
            self.assertIn(client, report)
        self.assertIn("heredados=1", report)
        self.assertIn("repetidos=1", report)
        self.assertNotIn("response-7", report)

    def test_vscode_compares_only_billed_spans_by_exact_id(self):
        source = FIXTURES / "sessions/rollout-agent-host.jsonl"
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"CODEX_HOME": tmp, "FORGE_HOME": ""}), \
                patch.object(Path, "home", return_value=Path(tmp)):
            path = Path(tmp) / "sessions" / source.name
            path.parent.mkdir()
            rows = source.read_text().splitlines()
            proxy = rows[3].replace('"openai"', '"vscode-proxy"')
            foreign = rows[3].replace("thread-5", "ancestor")
            second = [line.replace("turn-7", "turn-8").replace("response-9", "private-id")
                      .replace('"low"', '"medium"') for line in (rows[1], rows[2], rows[4], rows[6])]
            path.write_text("\n".join(rows + [proxy, foreign] + second) + "\n")
            telemetry = Path(tmp) / "forge/telemetry/vscode/copilot-chat.jsonl"
            telemetry.parent.mkdir(parents=True)

            def span(response, nano):
                return json.dumps({"traceId": "trace", "spanId": "span", "name": "chat", "attributes": {
                    "gen_ai.response.id": response, "copilot_chat.copilot_usage_nano_aiu": nano,
                }}) + "\n"

            telemetry.write_text(span("response-9", 0) + span("private-id", 1) + span(None, 2))
            with redirect_stdout(io.StringIO()) as output:
                self.assertEqual(probe.main(["codex", "vscode"]), 0)
            report = output.getvalue()
            self.assertIn("openai: respuestas=1, coincidencias=0", report)
            self.assertIn("vscode-proxy: respuestas=1, coincidencias=1", report)
            self.assertIn("sin_id=1", report)
            self.assertIn("cambios_esfuerzo=1", report)
            self.assertNotIn("private-id", report)

    def test_copilot_latest_only_reports_usage_of_last_call(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"COPILOT_HOME": tmp}), \
                redirect_stdout(io.StringIO()) as output:
            path = Path(tmp) / "session-store.db"
            self.assertEqual(probe.main(["copilot", "latest"]), 1)
            self.assertFalse(path.exists())
            db = sqlite3.connect(path)
            try:
                db.executescript("""
                    CREATE TABLE assistant_usage_events (id INTEGER PRIMARY KEY, model, reasoning_effort,
                        input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, reasoning_tokens,
                        total_nano_aiu, session_id);
                    INSERT INTO assistant_usage_events VALUES (1,'previous','low',1,0,0,1,0,0,'private');
                    INSERT INTO assistant_usage_events VALUES (2,'hawk-redtail','medium',20886,8704,0,17,10,131374000,'private');
                """)
                self.assertEqual(probe.main(["copilot", "latest"]), 0)
            finally:
                db.close()
            report = output.getvalue()
            for value in ("model=hawk-redtail", "reasoning_effort=medium", "total_nano_aiu=131374000"):
                self.assertIn(value, report)
            for value in ("previous", "private", tmp):
                self.assertNotIn(value, report)

    def test_copilot_window_isolates_new_agent_host_usage(self):
        source = (FIXTURES / "sessions/rollout-agent-host.jsonl").read_text()
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {
            "CODEX_HOME": tmp, "FORGE_HOME": tmp, "COPILOT_HOME": tmp,
        }):
            root = Path(tmp)
            sessions = root / "sessions"
            sessions.mkdir()
            (sessions / "rollout-old.jsonl").write_text(source)
            log = root / "telemetry/vscode/copilot-chat.jsonl"
            log.parent.mkdir(parents=True)
            span = json.dumps({"traceId": "private", "spanId": "s", "name": "chat", "attributes": {
                "gen_ai.response.id": "response-9", "copilot_chat.copilot_usage_nano_aiu": 500,
            }}) + "\n"
            log.write_text(span)
            db = sqlite3.connect(root / "session-store.db")
            try:
                db.execute("CREATE TABLE assistant_usage_events (total_nano_aiu INTEGER)")

                def send(_):
                    data = source.replace('"openai"', '"vscode-proxy"').replace("thread-5", "private-thread")
                    data = data.replace('"usage":{', '"usage":{"credits":23456789,')
                    (sessions / "rollout-new.jsonl").write_text(data)
                    with log.open("a") as out:
                        out.write(span + span.replace("500", "0"))
                    db.execute("INSERT INTO assistant_usage_events VALUES (123)")
                    db.commit()

                destination = root / "report.md"
                with patch("builtins.input", send), redirect_stdout(io.StringIO()) as output:
                    self.assertTrue(copilot_probe.run(destination))
            finally:
                db.close()
            report = output.getvalue()
            markdown = destination.read_text(encoding="utf-8")
            summary = report.split("--- Inicio del informe de Forge ---\n")[1].split("--- Fin del informe")[0]
            self.assertIn(f"```text\n{summary}```", markdown)
            self.assertNotIn("Responde solo", markdown)
            with patch("builtins.input") as again, redirect_stdout(io.StringIO()):
                self.assertFalse(copilot_probe.run(destination))
                again.assert_not_called()
            self.assertEqual(destination.read_text(encoding="utf-8"), markdown)
            for expected in ("vscode-proxy=1", "input_tokens=38981", "en usage=sí", "con consumo=1",
                             "nano-AIU=500", "Coincidencias exactas de respuesta=1", "variación de filas=1"):
                self.assertIn(expected, report)
            for secret in ("private", "response-9", "23456789", tmp):
                self.assertNotIn(secret, report)
                self.assertNotIn(secret, markdown)

    def test_copilot_window_rejects_chatgpt_and_detects_truncation(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {
            "CODEX_HOME": tmp, "FORGE_HOME": tmp, "COPILOT_HOME": tmp,
        }):
            path = Path(tmp) / "sessions/rollout-new.jsonl"
            path.parent.mkdir()
            log = Path(tmp) / "telemetry/vscode/copilot-chat.jsonl"
            log.parent.mkdir(parents=True)
            log.write_text('{"name":"old"}\n')

            def send(_):
                path.write_bytes((FIXTURES / "sessions/rollout-agent-host.jsonl").read_bytes())
                log.write_text("")

            with patch("builtins.input", send), redirect_stdout(io.StringIO()) as output:
                self.assertEqual(probe.main(["codex", "copilot"]), 1)
            self.assertIn("openai=1", output.getvalue())
            self.assertIn("truncado", output.getvalue())
            with patch("builtins.input", return_value=""), redirect_stdout(io.StringIO()) as output:
                self.assertEqual(probe.main(["codex", "copilot"]), 1)
            self.assertIn("Sin IDs comparables", output.getvalue())

            def partial(_):
                data = path.read_text().replace('"openai"', '"vscode-proxy"')
                (path.parent / "rollout-partial.jsonl").write_text(data.rstrip("\n"))

            with patch("builtins.input", partial), redirect_stdout(io.StringIO()) as output:
                self.assertEqual(probe.main(["codex", "copilot"]), 1)
            self.assertIn("vscode-proxy=1", output.getvalue())
            self.assertIn("Muestra no concluyente", output.getvalue())

    def test_saved_proxy_with_cache_write_preserves_the_total(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {
            "CODEX_HOME": str(FIXTURES), "FORGE_HOME": tmp,
        }), redirect_stdout(io.StringIO()) as output:
            self.assertTrue(copilot_probe.run(existing=0))
        report = output.getvalue()
        self.assertIn("cache_write_input_tokens=36451", report)
        self.assertIn("entrada sin caché=3", report)
        self.assertIn("total_tokens=36459", report)
        self.assertIn("duración desconocida", report)

    def test_saved_proxy_recovers_partial_tokens_and_matches_only_its_response(self):
        source = (FIXTURES / "sessions/rollout-agent-host.jsonl").read_text()
        proxy = source.replace('"openai"', '"vscode-proxy"').replace('"reasoning_output_tokens":0,', '')
        proxy = proxy.replace('"cached_input_tokens":0', '"cached_input_tokens":null')
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {
            "CODEX_HOME": tmp, "FORGE_HOME": tmp, "COPILOT_HOME": tmp,
        }), patch("builtins.input") as prompt, patch("copilot_probe.cli_totals") as totals:
            root = Path(tmp)
            archive = root / "archived_sessions"
            archive.mkdir()
            (archive / "rollout-old.jsonl").write_text(source)
            (archive / "rollout-private.jsonl").write_text(proxy)
            log = root / "telemetry/vscode/copilot-chat.jsonl"
            log.parent.mkdir(parents=True)
            span = json.dumps({"traceId": "private", "spanId": "s", "name": "chat", "attributes": {
                "gen_ai.response.id": "response-9", "copilot_chat.copilot_usage_nano_aiu": 500,
            }}) + "\n"
            log.write_text(span + span.replace("response-9", "unrelated"))
            destination = root / "report.md"
            with redirect_stdout(io.StringIO()):
                self.assertTrue(copilot_probe.run(destination, existing=0))
            prompt.assert_not_called()
            totals.assert_not_called()
            report = destination.read_text(encoding="utf-8")
            for expected in ("modelo=gpt-6-luna", "esfuerzo=low", "input_tokens=38981",
                             "cached_input_tokens=nulo", "reasoning_output_tokens=ausente",
                             "parcial compatible", "coincidencias exactas de respuesta con consumo=1",
                             "sin medición inicial"):
                self.assertIn(expected, report)
            for secret in ("private", "response-9", "thread-5", "unrelated", tmp, "nano-AIU=1000"):
                self.assertNotIn(secret, report)

    def test_saved_proxy_requires_unambiguous_selection_and_preserves_invalid_counters(self):
        source = (FIXTURES / "sessions/rollout-agent-host.jsonl").read_text().replace('"openai"', '"vscode-proxy"')
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {
            "CODEX_HOME": tmp, "FORGE_HOME": tmp,
        }), patch("builtins.input") as prompt:
            sessions = Path(tmp) / "sessions"
            sessions.mkdir()
            destination = Path(tmp) / "report.md"
            with redirect_stdout(io.StringIO()):
                self.assertFalse(copilot_probe.run(destination, existing=0))
            older = sessions / "rollout-a.jsonl"
            older.write_text(source)
            os.utime(older, (1000000000, 1000000000))
            (sessions / "rollout-b.jsonl").write_text(source.replace("38986", "10"))
            with redirect_stdout(io.StringIO()) as output:
                self.assertFalse(copilot_probe.run(destination, existing=0))
            self.assertIn("--existing N", output.getvalue())
            self.assertFalse(destination.exists())
            with redirect_stdout(io.StringIO()) as output:
                self.assertFalse(copilot_probe.run(destination, existing=1))
            report = destination.read_text(encoding="utf-8")
            self.assertIn("total_tokens=10", report)
            self.assertIn("total distinto", report)
            self.assertIn("vscode-proxy=1", report)
            self.assertIn("sin archivo de telemetría", report)
            with redirect_stdout(io.StringIO()):
                self.assertTrue(copilot_probe.run(existing=2))
            prompt.assert_not_called()

    def test_live_proxy_explains_invalid_usage_without_printing_arbitrary_values(self):
        source = (FIXTURES / "sessions/rollout-agent-host.jsonl").read_text().replace('"openai"', '"vscode-proxy"')
        for original, replacement, expected in (
            ('"input_tokens":38981,', '', "falta input_tokens"),
            ('"output_tokens":5', '"output_tokens":"private"', "output_tokens no es un entero"),
            ('"cached_input_tokens":0', '"cached_input_tokens":true', "cached_input_tokens no es un entero"),
            ('"cached_input_tokens":0', '"cached_input_tokens":40000', "caché superior"),
            ('"reasoning_output_tokens":0', '"reasoning_output_tokens":6', "razonamiento superior"),
            ('"cache_write_input_tokens":0', '"cache_write_input_tokens":38982', "caché superior"),
        ):
            with self.subTest(expected), tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {
                "CODEX_HOME": tmp, "FORGE_HOME": tmp, "COPILOT_HOME": tmp,
            }):
                path = Path(tmp) / "sessions/rollout-test.jsonl"
                path.parent.mkdir()
                with patch("builtins.input", lambda _: path.write_text(source.replace(original, replacement))), \
                        redirect_stdout(io.StringIO()) as output:
                    self.assertFalse(copilot_probe.run())
                self.assertIn(expected, output.getvalue())
                self.assertIn("total_tokens=38986", output.getvalue())
                self.assertNotIn("private", output.getvalue())

    def test_content_and_partial_lines_are_excluded(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rollout-test.jsonl"
            lines = [
                {"type": "session_meta", "payload": {"base_instructions": "private"}},
                {"type": "response_item", "payload": {"text": "token_usage_record"}},
                {"type": "event_msg", "payload": {"type": "token_count"}},
                {"type": "token_usage_record", "payload": {"response_id": "r", "text": "private"}},
            ]
            path.write_bytes(b"".join(json.dumps(line).encode() + b"\n" for line in lines)
                             + b'{"type":"token_usage_record",')
            data = list(codex_probe.metadata(path))
            self.assertEqual([kind for kind, _ in data], ["session_meta", "token_usage_record"])
            self.assertNotIn("private", repr(data))
            self.assertEqual(data[1][1]["response_id"], "r")

    def test_archive_and_conflicting_replay(self):
        source = FIXTURES / "sessions" / "rollout-thread-1.jsonl"
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"CODEX_HOME": tmp}):
            archive = Path(tmp) / "archived_sessions"
            archive.mkdir()
            path = archive / source.name
            path.write_bytes(source.read_bytes())
            with redirect_stdout(io.StringIO()):
                self.assertTrue(codex_probe.verify_turns("thread-1", probe.check))
                # El mismo ID con otras medidas contradice la hipótesis de identidad.
                last = json.loads(path.read_bytes().splitlines()[-1])
                last["payload"]["usage"]["input_tokens"] += 1
                with path.open("ab") as stream:
                    stream.write(json.dumps(last).encode() + b"\n")
                self.assertEqual(probe.main(["codex", "local"]), 1)


if __name__ == "__main__":
    unittest.main()
