"""Pruebas sin llamadas a modelos. CODEX_HOME siempre apunta a muestras anonimizadas."""
from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import codex_probe
import probe

FIXTURES = Path(__file__).parent / "testdata" / "codex"


class CodexProbeTest(unittest.TestCase):
    def test_clients_and_inherited_response(self):
        with patch.dict(os.environ, {"CODEX_HOME": str(FIXTURES)}), redirect_stdout(io.StringIO()) as output:
            self.assertEqual(probe.main(["codex", "local"]), 0)
            self.assertTrue(codex_probe.verify_turns("thread-1", probe.check))
        report = output.getvalue()
        for client in ("Desktop", "VS Code", "exec"):
            self.assertIn(client, report)
        self.assertIn("heredados=1", report)
        self.assertIn("repetidos=1", report)
        self.assertNotIn("response-7", report)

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
