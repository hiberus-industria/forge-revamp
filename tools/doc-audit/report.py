#!/usr/bin/env python3
"""Fase 4: genera docs/review/findings-detail.md y coverage.md a partir de docs/review/out/workflow-result.json."""
import json
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
d = json.loads((ROOT / "docs/review/out/workflow-result.json").read_text())
inv = json.loads((ROOT / "docs/review/out/inventory.json").read_text())
SEV = {"S1": "contrato / datos en campo", "S2": "esquema BD", "S3": "API", "S4": "dominio", "S5": "UI", "S6": "redacción / plan"}
fs = d["findings"]
conf = [f for f in fs if f["verdict"] and f["verdict"]["verdict"] == "confirmado"]
conf.sort(key=lambda f: (f["verdict"]["severity"], f["file"], f["line"]))
out = ["# Hallazgos confirmados · detalle (generado por tools/doc-audit/report.py)", "",
       f"{len(conf)} confirmados de {len(fs)} brutos · "
       f"{sum(1 for f in fs if f['verdict'] and f['verdict']['verdict']=='duplicado')} duplicados · "
       f"{sum(1 for f in fs if f['verdict'] and f['verdict']['verdict']=='refutado')} refutados.", ""]
cur = None
for f in conf:
    s = f["verdict"]["severity"]
    if s != cur:
        cur = s
        out += [f"## {s} · {SEV[s]}", ""]
    out += [f"### {f['id']} · {f['title']}",
            f"`{f['file']}:{f['line']}` · {f['pass']} · {f['category']} · **{f['resolution']}** · {f['entity']}", "",
            f"- **Evidencia:** {f['evidence']}", f"- **Impacto:** {f['impact']}",
            f"- **Propuesta:** {f['proposal']}", f"- **Verificación:** {f['verdict']['note']}", ""]
out += ["## Descartados en la verificación", ""]
for f in fs:
    v = f["verdict"]
    if v and v["verdict"] != "confirmado":
        extra = f" (de {v.get('duplicate_of')})" if v["verdict"] == "duplicado" and v.get("duplicate_of") else ""
        out.append(f"- {f['id']} · {v['verdict']}{extra} · {f['title']} — {v['note']}")
(ROOT / "docs/review/findings-detail.md").write_text("\n".join(out) + "\n")

passes = [c["pass"] for c in d["coverage"]]
rows = ["| Fichero | " + " | ".join(passes) + " |", "|---|" + "---|" * len(passes)]
for f in inv:
    if f["kind"] == "prototype-night":
        continue
    cells = []
    for c in d["coverage"]:
        txt = " ".join(c["files"])
        name = f["path"]
        hit = name in txt or (f["kind"] == "prototype" and "prototype/*.dc.html" in txt) or (name.split("/")[-1].split(".")[0] in txt and f["kind"] != "prototype")
        cells.append("✓" if hit else "·")
    rows.append(f"| `{f['path']}` | " + " | ".join(cells) + " |")
head = ["# Cobertura fichero × pasada (generado)", "",
        "✓ = la pasada leyó o buscó en el fichero (declarado por el agente); · = no lo necesitó para su lista. "
        "Todos los ficheros los recorrió además la fase 1 (script).", "",
        "| Pasada | Elementos evaluados | Hallazgos brutos |", "|---|---|---|"]
head += [f"| {c['pass']} | {c['elements']} | {c['findings']} |" for c in d["coverage"]]
(ROOT / "docs/review/coverage.md").write_text("\n".join(head + [""] + rows) + "\n")
print(len(conf))
