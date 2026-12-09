#!/usr/bin/env python3
"""Muestra el detalle compacto de uno o varios hallazgos de la auditoría.

Uso: python3 tools/doc-audit/show.py F004 F008 …
"""
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
data = json.loads((ROOT / "docs/review/out/workflow-result.json").read_text())
by_id = {f["id"]: f for f in data["findings"]}
for fid in sys.argv[1:]:
    f = by_id[fid]
    note = (f.get("verdict") or {}).get("note", "")
    print(f"## {fid} {f['file']}:{f['line']} · {f['title']}")
    print(f"EV: {f['evidence']}\nPROP: {f['proposal']}\nVER: {note}\n")
